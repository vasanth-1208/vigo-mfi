import React, { useEffect, useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { 
  ArrowLeft, 
  Phone, 
  Clock, 
  Calculator, 
  CheckCircle2, 
  ShieldCheck, 
  AlertCircle,
  UserCheck,
  Edit3,
  Printer,
  X,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  MapPin
} from 'lucide-react';
import { DetailPrevNextNav } from '../components/DetailPrevNextNav';
import { DateInputWithArrows } from '../components/DateInputWithArrows';
import { toLoanNavItems } from '../utils/loanNavQueue';
import { invalidateLedgerAndDashboardQueries } from '../utils/queryInvalidation';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { formatCollectedDateTime, getIstDateString } from '../utils/dateUtils';
import { generateLoanStatementPdf } from '../utils/loanStatementPdf';
import { SortableTh } from '../components/SortableTh';
import { useTableSort } from '../utils/tableSort';
import { getInstallmentUnits, getLoanMonthlyScheduleLabel, isMonthlyLoan } from '../utils/scheduleLabel';
import { formatInstallmentStatusLabel, formatLoanStatusLabel } from '../utils/loanStatusLabel';
import { formatShortCustomerId, formatShortLoanNumber, formatProductTierName, validateShortOrCanonicalLoanNumber } from '../utils/loanNumber';
import { sanitizePhoneInput, validateOptionalPhone10, formatGuardianDisplay } from '../utils/phoneValidation';
import { CustomerLocationModal } from '../components/CustomerLocationModal';
import { buildGoogleMapsUrl } from '../utils/location';
import { uiAlert, uiConfirm } from '../utils/uiConfirm';
import { numInputValue, parseNumInput } from '../utils/numberInput';
import { AadhaarUidaiLinkButton } from '../components/AadhaarUidaiLinkButton';
import { CustomerContactActions } from '../components/CustomerContactActions';
import { formatOnTimeDisplay } from '../utils/onTimeStats';

export const LoanDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { selectedBranchId, branches } = useBranch();
  const { user } = useAuth();
  const { canEdit: pageCanEdit, canDelete: pageCanDelete } = usePagePermission('loans');
  const queryClient = useQueryClient();
  const [isSettleModalOpen, setIsSettleModalOpen] = useState(false);
  const [settleDate, setSettleDate] = useState<string>(getIstDateString());
  const [settleMethod, setSettleMethod] = useState<'CASH' | 'BANK_TRANSFER'>('CASH');
  const [settleCaId, setSettleCaId] = useState<string>('');
  const [settleRemarks, setSettleRemarks] = useState('');
  const [manualDiscount, setManualDiscount] = useState<number>(0);
  const [savingsReturnOption, setSavingsReturnOption] = useState<'RETURN_NOW' | 'HOLD'>('RETURN_NOW');
  const [settleSavingsSource, setSettleSavingsSource] = useState<'' | 'BRANCH_VAULT' | 'STAFF_HANDOVER'>('');
  const [settleCollectionSource, setSettleCollectionSource] = useState<'' | 'BRANCH_VAULT' | 'STAFF_HANDOVER'>('');
  const [isAssignModalOpen, setIsAssignModalOpen] = useState(false);
  const [locationModalCustomer, setLocationModalCustomer] = useState<any | null>(null);
  const [selectedStaffId, setSelectedStaffId] = useState('');

  // Edit Loan Modal States (Manager & Admin - All Fields)
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editLoanForm, setEditLoanForm] = useState({
    loanNumber: '',
    productType: '',
    cycle: 1,
    principal: 0,
    interestAmount: 0,
    docCharges: 0,
    savingsAmount: 0,
    totalPayable: 0,
    outstandingTotal: 0,
    totalPaid: 0,
    tenureWeeks: 0,
    status: 'ACTIVE',
    collectionDay: 'MONDAY',
    repaymentFrequency: 'WEEKLY',
    assignedStaffId: '',
    assignedStaffName: '',
    customerName: '',
    customerPhone: '',
    guardianRelation: '',
    spouseName: '',
    nomineeName: '',
    nomineePhone: '',
    notes: ''
  });
  const [editLoanError, setEditLoanError] = useState('');
  const [collapsedRows, setCollapsedRows] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setIsSettleModalOpen(false);
    setIsAssignModalOpen(false);
    setIsEditModalOpen(false);
    setLocationModalCustomer(null);
    setCollapsedRows({});
    setEditLoanError('');
  }, [id]);

  const approveMutation = useMutation({
    mutationFn: () => api.approveLoan(id!, `Approved by ${user?.name}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loan', id] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to approve loan')
  });

  const rejectMutation = useMutation({
    mutationFn: () => api.rejectLoan(id!, `Rejected by ${user?.name}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loan', id] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to reject loan')
  });

  const { data, isLoading } = useQuery({
    queryKey: ['loan', id],
    queryFn: () => api.getLoan(id!),
    enabled: !!id
  });

  const { data: loanTiersData } = useQuery({
    queryKey: ['loanTiers'],
    queryFn: () => api.getLoanPresets(),
    staleTime: 5 * 60 * 1000
  });
  const dbTiers = loanTiersData?.tiers || loanTiersData?.presets || [];

  const { data: quoteData } = useQuery({
    queryKey: ['settlementQuote', id, settleDate],
    queryFn: () => api.getSettlementQuote(id!, settleDate),
    enabled: !!id && (data?.loan?.status === 'ACTIVE' || data?.loan?.status === 'OVERDUE' || data?.loan?.status === 'LIVE_OD' || data?.loan?.status === 'CLOSED_OD')
  });

  const disburseMutation = useMutation({
    mutationFn: () => api.disburseLoan(id!),
    onSuccess: () => {
      invalidateLedgerAndDashboardQueries(queryClient, [['loan', id], ['loans']]);
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to disburse loan')
  });

  const settleMutation = useMutation({
    mutationFn: (settleData: any) => api.settleLoan(id!, settleData),
    onSuccess: () => {
      invalidateLedgerAndDashboardQueries(queryClient, [['loan', id], ['loans'], ['expenses']]);
      setIsSettleModalOpen(false);
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to settle loan')
  });

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', data?.loan?.branchId?._id || data?.loan?.branchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: data?.loan?.branchId?._id || data?.loan?.branchId }),
    enabled: !!data?.loan
  });
  const staffUsers = (staffUsersData?.users || []).filter((u: any) => u.active !== false && u.status !== 'INACTIVE');

  const assignStaffMutation = useMutation({
    mutationFn: (staffId: string) => api.assignLoanStaff(id!, staffId),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['loan', id] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      queryClient.invalidateQueries({ queryKey: ['staffCollections'] });
      queryClient.invalidateQueries({ queryKey: ['pendingFollowUps'] });
      setIsAssignModalOpen(false);
      uiAlert(res?.message || 'Staff transferred successfully!');
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to transfer staff');
    }
  });

  const updateLoanMutation = useMutation({
    mutationFn: (updateData: any) => api.updateLoan(id!, updateData),
    onSuccess: () => {
      invalidateLedgerAndDashboardQueries(queryClient, [
        ['loan', id],
        ['loans'],
        ['customer'],
        ['customers'],
        ['groups'],
        ['collections']
      ]);
      setIsEditModalOpen(false);
      setEditLoanError('');
    },
    onError: (err: any) => {
      setEditLoanError(err.message || 'Failed to update loan');
    }
  });

  const handleOpenEditLoan = () => {
    if (!loan) return;
    setEditLoanForm({
      loanNumber: formatShortLoanNumber(loan.loanNumber || ''),
      productType: loan.productType || '',
      cycle: loan.cycle || 1,
      principal: loan.principal || 0,
      interestAmount: loan.interestAmount || 0,
      docCharges: loan.docCharges || 0,
      savingsAmount: loan.savingsAmount || 0,
      totalPayable: loan.totalPayable || 0,
      outstandingTotal: loan.outstandingTotal !== undefined ? loan.outstandingTotal : ((loan.totalPayable || 0) - (loan.totalPaid || 0)),
      totalPaid: loan.totalPaid || 0,
      tenureWeeks: loan.tenureWeeks || 0,
      status: loan.status || 'ACTIVE',
      collectionDay: loan.collectionDay || loan.groupId?.collectionDay || 'MONDAY',
      repaymentFrequency: loan.repaymentFrequency || 'WEEKLY',
      assignedStaffId: loan.assignedStaffId?._id ? String(loan.assignedStaffId._id) : (loan.assignedStaffId ? String(loan.assignedStaffId) : ''),
      assignedStaffName: loan.assignedStaffName || loan.assignedStaffId?.name || '',
      customerName: loan.customerName || loan.customerId?.name || '',
      customerPhone: loan.customerPhone || loan.customerId?.phone || '',
      guardianRelation: loan.guardianRelation || loan.customerId?.guardianRelation || '',
      spouseName: loan.spouseName || loan.customerId?.spouseName || '',
      nomineeName: loan.nomineeName || loan.customerId?.nomineeName || '',
      nomineePhone: loan.nomineePhone || loan.customerId?.nomineePhone || '',
      notes: loan.notes || ''
    });
    setEditLoanError('');
    setIsEditModalOpen(true);
  };

  const handleEditLoanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const lnCheck = validateShortOrCanonicalLoanNumber(editLoanForm.loanNumber);
    if (!lnCheck.ok) {
      setEditLoanError(('message' in lnCheck && lnCheck.message) || 'Invalid Loan Account format.');
      return;
    }
    if (!String(editLoanForm.customerName || '').trim()) {
      setEditLoanError('Customer Full Name cannot be blank.');
      return;
    }
    if (!Number.isFinite(Number(editLoanForm.cycle)) || Number(editLoanForm.cycle) < 1) {
      setEditLoanError('Loan Cycle must be at least 1.');
      return;
    }
    const custPhErr = validateOptionalPhone10(
      editLoanForm.customerPhone,
      'Customer Primary Phone',
      loan?.customerPhone || loan?.customerId?.phone || ''
    );
    if (custPhErr) {
      setEditLoanError(custPhErr);
      return;
    }
    const nomPhErr = validateOptionalPhone10(
      editLoanForm.nomineePhone,
      'Nominee Phone',
      loan?.nomineePhone || loan?.customerId?.nomineePhone || ''
    );
    if (nomPhErr) {
      setEditLoanError(nomPhErr);
      return;
    }
    updateLoanMutation.mutate(editLoanForm);
  };

  const rawInstallments = data?.installments || [];
  const rawPayments = data?.payments || [];

  const paymentsByInstallment = useMemo(() => {
    const map: Record<string, any[]> = {};
    const instIdByNo = new Map<number, string>();
    for (const ins of rawInstallments) {
      if (ins?._id) {
        map[String(ins._id)] = [];
        instIdByNo.set(Number(ins.installmentNumber), String(ins._id));
      }
    }

    for (const p of rawPayments) {
      if (!p || p.isReversed) continue;
      const allocs = Array.isArray(p.allocations) ? p.allocations : [];
      if (allocs.length > 0) {
        for (const a of allocs) {
          const targetId = a.installmentId
            ? String(a.installmentId)
            : instIdByNo.get(Number(a.installmentNumber));
          if (!targetId || !map[targetId]) continue;
          map[targetId].push({
            _id: `${p._id}-${a.installmentNumber || targetId}`,
            receiptNumber: p.receiptNumber,
            paymentDate: p.paymentDate || p.createdAt,
            createdAt: p.createdAt,
            amount: a.amount ?? p.amount,
            principalPortion: a.principalPortion || 0,
            interestPortion: a.interestPortion || 0,
            savingsPortion: a.savingsPortion || 0,
            paymentMethod: p.paymentMethod || 'CASH',
            remarks: p.remarks || '',
            isSyntheticLedger: Boolean(p.isSyntheticLedger)
          });
        }
      } else if (p.isSyntheticLedger) {
        const m = String(p.receiptNumber || '').match(/LEDGER-[WM](\d+)/i);
        const targetId = m ? instIdByNo.get(Number(m[1])) : undefined;
        if (targetId && map[targetId]) {
          map[targetId].push({
            _id: p._id,
            receiptNumber: p.receiptNumber,
            paymentDate: p.paymentDate || p.createdAt,
            createdAt: p.createdAt,
            amount: p.amount || 0,
            principalPortion: 0,
            interestPortion: 0,
            savingsPortion: 0,
            paymentMethod: p.paymentMethod || 'CASH',
            remarks: p.remarks || '',
            isSyntheticLedger: true
          });
        }
      }
    }

    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => {
        const tA = new Date(a.paymentDate || a.createdAt || 0).getTime();
        const tB = new Date(b.paymentDate || b.createdAt || 0).getTime();
        if (tA !== tB) return tA - tB;
        return String(a.receiptNumber || '').localeCompare(String(b.receiptNumber || ''), undefined, { numeric: true });
      });
    }
    return map;
  }, [rawInstallments, rawPayments]);

  const lastInstDueKey = useMemo(() => {
    if (!Array.isArray(rawInstallments) || rawInstallments.length === 0) return '';
    const last = rawInstallments[rawInstallments.length - 1];
    return last?.dueDate ? getIstDateString(last.dueDate) : '';
  }, [rawInstallments]);
  const isLastLoanInstCrossed =
    data?.loan?.status === 'CLOSED_OD' ||
    (Boolean(lastInstDueKey) && lastInstDueKey < getIstDateString());

  const { sortState: instSortState, toggleSort: toggleInstSort, sortedRows: sortedInstallments } = useTableSort(rawInstallments, {
    installmentNumber: (i: any) => Number(i.installmentNumber || 0),
    dueDate: (i: any) => i.dueDate || '',
    paidDate: (i: any) => i.paidDate || '',
    expectedAmount: (i: any) => Number(i.expectedAmount || 0),
    allocatedPrincipal: (i: any) => Number(i.allocatedPrincipal || 0),
    allocatedInterest: (i: any) => Number(i.allocatedInterest || 0),
    allocatedSavings: (i: any) => Number(i.allocatedSavings || 0),
    paidAmount: (i: any) => Number(i.paidAmount || 0),
    balanceAmount: (i: any) => Number(i.balanceAmount || 0),
    status: (i: any) => formatInstallmentStatusLabel(i.status, i.dueDate, isLastLoanInstCrossed)
  });

  const { sortState: paySortState, toggleSort: togglePaySort, sortedRows: sortedPayments } = useTableSort(rawPayments, {
    paymentDate: (p: any) => p.paymentDate || p.createdAt || '',
    amount: (p: any) => Number(p.amount || 0),
    paymentMethod: (p: any) => p.paymentMethod || '',
    receiptNumber: (p: any) => p.receiptNumber || '',
    collector: (p: any) =>
      p.collectorId?.name || p.collectorName || loan?.assignedStaffId?.name || loan?.assignedStaffName || loan?.groupId?.staffName || 'Branch Staff',
    remarks: (p: any) => (p.isReversed ? 'REVERSED' : p.remarks || 'Master Ledger Repayment')
  });

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-5 w-36 bg-stone-200 dark:bg-stone-800 rounded-md" />
        <div className="glass-skeleton p-6 rounded-2xl space-y-4">
          <div className="h-6 w-60 bg-stone-300 dark:bg-stone-700 rounded-md" />
          <div className="h-4 w-80 bg-stone-200 dark:bg-stone-800 rounded-md" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-20 bg-stone-200/70 dark:bg-stone-800/70 rounded-xl" />
            ))}
          </div>
        </div>
        <div className="glass-skeleton p-5 rounded-2xl space-y-3">
          <div className="h-4 w-52 bg-stone-300 dark:bg-stone-700 rounded-md" />
          {[0, 1, 2, 3, 4, 5].map((r) => (
            <div key={r} className="h-9 bg-stone-200/70 dark:bg-stone-800/70 rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  const loan = data?.loan;
  const installments = sortedInstallments;
  const payments = sortedPayments;
  const quote = quoteData?.quote;

  const totalPaid = (loan?.status === 'SETTLED' || loan?.status === 'CLOSED')
    ? (loan.totalPaid ?? loan.totalPayable ?? 0)
    : (loan?.totalPaid !== undefined && loan.totalPaid > 0
        ? loan.totalPaid 
        : installments.reduce((acc: number, inst: any) => acc + (inst.paidAmount || 0), 0));
  const outstandingTotal = (loan?.status === 'SETTLED' || loan?.status === 'CLOSED')
    ? 0
    : (loan?.outstandingTotal !== undefined && loan.outstandingTotal >= 0
        ? loan.outstandingTotal 
        : Math.max(0, (loan?.totalPayable || 0) - totalPaid));

  if (!loan) {
    return (
      <div className="bg-white p-8 rounded-xl text-center space-y-3">
        <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
        <h3 className="text-base font-bold text-slate-800">Loan Not Found</h3>
        <Link to="/loans" state={{ restoreNavFilters: true }} className="text-xs text-brand-600 hover:underline">
          &larr; Back to loans
        </Link>
      </div>
    );
  }

  const loanCaps = getPageCapabilities(user, 'loans', extractBranchId(loan.branchId) || selectedBranchId);
  const custCaps = getPageCapabilities(user, 'customers', extractBranchId(loan.branchId) || selectedBranchId);
  const canEditLoan = loanCaps.canEdit && pageCanEdit;
  const canEditCustomerLoc = custCaps.canEdit;
  const canDelete = loanCaps.canDelete && pageCanDelete;
  const customerProfileId = loan.customerId?._id || (typeof loan.customerId === 'string' ? loan.customerId : '');
  const customerObj = typeof loan.customerId === 'object' ? loan.customerId : null;
  const loanCreatedDate = loan.loanDate || loan.disbursedDate || loan.createdAt;

  return (
    <div className="space-y-6">
      {/* Top Navigation & Action Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/loans"
            state={{ restoreNavFilters: true }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Loan Portfolio</span>
          </Link>

          <DetailPrevNextNav
            entityKey="loan"
            currentId={id}
            basePath="/loans"
            fetchPage={async (qp, p) => {
              const res = await api.getLoans({ ...qp, page: p });
              return {
                items: toLoanNavItems(res?.loans || []),
                totalPages: Number(res?.pagination?.pages ?? 1),
                total: Number(res?.pagination?.total ?? 0)
              };
            }}
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={async () => {
              const doc = await generateLoanStatementPdf({
                loan,
                customer: customerObj,
                installments,
                payments: rawPayments,
                branch: loan.branchId
              });
              doc.save(`Statement_${formatShortLoanNumber(loan.loanNumber)}_${customerObj?.name || 'Loan'}.pdf`);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 font-bold rounded-xl text-xs border border-emerald-300 transition cursor-pointer shadow-xs"
            title="Download Customer & Loan Account Repayment Statement PDF"
          >
            <Printer className="w-3.5 h-3.5 text-emerald-700" />
            <span>Statement PDF</span>
          </button>
          <Link
            to={`/loans/${id}/collection-card`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-900 font-bold rounded-xl text-xs border border-blue-300 transition cursor-pointer shadow-xs"
            title="View & Download Printable Collection Card Passbook PDF"
          >
            <Printer className="w-3.5 h-3.5 text-blue-700" />
            <span>Collection Card / PDF</span>
          </Link>
          {canEditLoan && (
            <button
              onClick={handleOpenEditLoan}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-xl text-xs border border-amber-300 transition cursor-pointer shadow-xs"
              title="Edit all fields of loan"
            >
              <Edit3 className="w-3.5 h-3.5 text-amber-700" />
              <span>Edit Loan</span>
            </button>
          )}
        </div>
      </div>

      {/* Account Overview Header */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-stretch justify-between gap-6">
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <span title={loan.loanNumber} className="font-mono text-xs font-bold px-2.5 py-1 rounded bg-slate-100 text-slate-700">
              {formatShortLoanNumber(loan.loanNumber)}
            </span>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
              loan.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
              loan.status === 'SUBMITTED' ? 'bg-blue-100 text-blue-800 border border-blue-300' :
              loan.status === 'APPROVED' ? 'bg-teal-100 text-teal-800 border border-teal-300' :
              loan.status === 'BAD_DEBT' ? 'bg-purple-100 text-purple-900 border border-purple-300 font-black' :
              loan.status === 'CLOSED_OD' || loan.status === 'OVERDUE' ? 'bg-rose-100 text-rose-800 border border-rose-300 font-bold' :
              loan.status === 'LIVE_OD' || loan.status === 'PENDING' ? 'bg-amber-100 text-amber-900 border border-amber-300 font-bold' :
              loan.status === 'SETTLED' ? 'bg-purple-100 text-purple-800 border border-purple-300' :
              'bg-slate-100 text-slate-600 border border-slate-300'
            }`}>
              {formatLoanStatusLabel(loan.status)}
            </span>
            <span className="text-xs font-semibold text-slate-500">
              Cycle {loan.cycle} &bull; {formatProductTierName(loan.productType, loan.principal, loan.tenureWeeks, dbTiers, loan.interestAmount)}
            </span>
          </div>
          <h2 className="text-2xl font-black text-slate-900">
            {loan.customerId?.name || loan.customerName || 'Customer'} {loan.customerId?.customerId ? <span title={loan.customerId.customerId}>({formatShortCustomerId(loan.customerId.customerId)})</span> : ''}
          </h2>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {(loan.customerId?.phone || loan.customerPhone) && (loan.customerId?.phone || loan.customerPhone) !== '-' && (
              <a
                href={`tel:${(loan.customerId?.phone || loan.customerPhone).replace(/[^0-9+]/g, '')}`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#edf5ef] hover:bg-emerald-50 text-stone-900 hover:text-emerald-800 font-bold rounded-lg border border-[#cde0d3] hover:border-emerald-300 text-xs transition cursor-pointer"
                title={`Click to call ${loan.customerId?.name || loan.customerName} (${loan.customerId?.phone || loan.customerPhone})`}
              >
                <Phone className="w-3 h-3 text-emerald-600" />
                <span>{loan.customerId?.phone || loan.customerPhone}</span>
              </a>
            )}
            {(loan.customerId?.nomineePhone || loan.nomineePhone) && (loan.customerId?.nomineePhone || loan.nomineePhone) !== '-' && (() => {
              const nomName = String(loan.nomineeName || loan.customerId?.nomineeName || '').trim();
              const nomLabel = nomName && nomName !== '-' ? nomName : 'Nominee';
              const nomPhoneVal = String(loan.customerId?.nomineePhone || loan.nomineePhone);
              return (
                <a
                  href={`tel:${nomPhoneVal.replace(/[^0-9+]/g, '')}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#f5faf6] hover:bg-emerald-50 text-stone-700 hover:text-emerald-800 font-medium rounded-lg border border-[#cde0d3] hover:border-emerald-300 text-xs transition cursor-pointer"
                  title={`Click to call ${nomLabel} (${nomPhoneVal})`}
                >
                  <Phone className="w-3 h-3 text-stone-500" />
                  <span>{nomLabel}: {nomPhoneVal}</span>
                </a>
              );
            })()}
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500">
            <span>Group: <strong className="text-slate-800">{loan.groupId?.name || loan.groupName || 'Unassigned'}</strong></span>
            <span className="inline-flex items-center gap-1.5">
              <span>Route: <strong className="text-brand-700 uppercase">{loan.groupId?.collectionDay || loan.collectionDay}</strong></span>
              {getLoanMonthlyScheduleLabel(loan) && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-indigo-100 text-indigo-800 border border-indigo-300">
                  {getLoanMonthlyScheduleLabel(loan)}
                </span>
              )}
            </span>
            <span>Branch: <strong className="text-slate-800">{loan.branchId?.name}</strong></span>
            {loan.approvedBy && (
              <span className="flex items-center gap-1 text-emerald-700 font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Approved by {loan.approvedBy.name}</span>
              </span>
            )}
            <span>Assigned Staff: <strong className="text-amber-800 font-bold">{loan.assignedStaffName || loan.assignedStaffId?.name || 'Branch Manager'}</strong></span>
            <span>
              Loan Created Date:{' '}
              <strong className="text-slate-800">
                {loanCreatedDate
                  ? new Date(loanCreatedDate).toLocaleDateString('en-IN', {
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric'
                    })
                  : '—'}
              </strong>
            </span>
          </div>
        </div>

        {/* Right Column: Open Customer + Action Buttons */}
        <div className="flex flex-col md:items-end justify-between gap-3 shrink-0">
          {customerProfileId && (
            <div className="flex items-center gap-2 self-start md:self-end flex-wrap">
              {customerObj?.location?.lat != null && customerObj?.location?.lng != null && (
                <a
                  href={buildGoogleMapsUrl(customerObj.location)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center p-2 bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-300 rounded-xl shadow-xs transition"
                  title={`Open Customer Location (${Number(customerObj.location.lat).toFixed(5)}, ${Number(customerObj.location.lng).toFixed(5)})`}
                >
                  <MapPin className="w-4 h-4" />
                </a>
              )}
              {canEditCustomerLoc && customerObj && (
                <button
                  type="button"
                  onClick={() => setLocationModalCustomer(customerObj)}
                  className="inline-flex items-center gap-1 px-2.5 py-2 bg-[#edf5ef] hover:bg-emerald-100 text-emerald-900 font-bold rounded-xl text-xs border border-[#cde0d3] shadow-xs transition cursor-pointer"
                  title={customerObj?.location?.lat != null ? 'Edit Customer Location' : 'Add Customer Location'}
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>{customerObj?.location?.lat != null ? 'Edit Loc' : 'Add Loc'}</span>
                </button>
              )}
              <Link
                to={`/customers/${customerProfileId}`}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold rounded-xl text-xs shadow-xs transition"
                title="Open customer profile & loan cycle history"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open Customer</span>
              </Link>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
          {canEditLoan && (
            <button
              onClick={() => {
                setSelectedStaffId(loan.assignedStaffId?._id || loan.assignedStaffId || 'MANAGER');
                setIsAssignModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl text-xs shadow-xs transition cursor-pointer"
            >
              <UserCheck className="w-4 h-4" />
              <span>Transfer Staff</span>
            </button>
          )}

          {canEditLoan && (loan.status === 'VERIFIED' || loan.status === 'SUBMITTED' || loan.status === 'PENDING_VERIFICATION') && (
            <>
              <button
                onClick={async () => {
                  const custName = loan.customerId?.name || loan.customerName || 'Customer';
                  const ok = await uiConfirm({
                    title: 'Approve Loan Application?',
                    subtitle: `${custName} • ${formatShortLoanNumber(loan.loanNumber)}`,
                    message: `Are you sure you want to approve this ₹${Number(loan.principal || 0).toLocaleString('en-IN')} loan application?`,
                    details: 'Once approved, the loan will be ready for disbursement to the branch vault.',
                    tone: 'info',
                    confirmLabel: 'Yes, Approve'
                  });
                  if (ok) approveMutation.mutate();
                }}
                disabled={approveMutation.isPending}
                className="px-4 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl text-xs shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                {approveMutation.isPending ? 'Approving...' : 'Approve Application'}
              </button>
              <button
                onClick={async () => {
                  const custName = loan.customerId?.name || loan.customerName || 'Customer';
                  const ok = await uiConfirm({
                    title: 'Reject Loan Application?',
                    subtitle: `${custName} • ${formatShortLoanNumber(loan.loanNumber)}`,
                    message: `Are you sure you want to reject this ₹${Number(loan.principal || 0).toLocaleString('en-IN')} loan application?`,
                    details: 'The loan application status will be set to REJECTED.',
                    tone: 'danger',
                    confirmLabel: 'Yes, Reject Loan'
                  });
                  if (ok) rejectMutation.mutate();
                }}
                disabled={rejectMutation.isPending}
                className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl text-xs shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                {rejectMutation.isPending ? 'Rejecting...' : 'Reject'}
              </button>
            </>
          )}

          {canEditLoan && loan.status === 'APPROVED' && (
            <button
              onClick={async () => {
                const custName = loan.customerId?.name || loan.customerName || 'Customer';
                const ok = await uiConfirm({
                  title: 'Disburse Loan from Vault?',
                  subtitle: `${custName} • ${formatShortLoanNumber(loan.loanNumber)}`,
                  message: `Are you sure you want to disburse ₹${Number(loan.principal || 0).toLocaleString('en-IN')} principal and activate the repayment schedule?`,
                  details: 'This immediately records a Cashbook DEBIT outflow and reduces the Branch Cash balance.',
                  tone: 'warning',
                  confirmLabel: 'Yes, Disburse Loan'
                });
                if (ok) disburseMutation.mutate();
              }}
              disabled={disburseMutation.isPending}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold shadow-xs transition cursor-pointer"
            >
              {disburseMutation.isPending ? 'Disbursing...' : 'Disburse Loan to Vault'}
            </button>
          )}

          {(loan.status === 'ACTIVE' || loan.status === 'OVERDUE' || loan.status === 'LIVE_OD' || loan.status === 'CLOSED_OD') && (
            <button
              onClick={() => {
                setSettleDate(getIstDateString());
                setManualDiscount(0);
                setSavingsReturnOption('RETURN_NOW');
                setSettleRemarks('');
                setSettleMethod('CASH');
                setSettleCaId('');
                setSettleSavingsSource('');
                setSettleCollectionSource('');
                setIsSettleModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-semibold shadow-xs transition cursor-pointer"
            >
              <Calculator className="w-4 h-4" />
              <span>{!canEditLoan ? 'View Pre Close' : 'Pre Close'}</span>
            </button>
          )}
          </div>
        </div>
      </div>

      {/* Field KYC Verification Credentials Card */}
      {(() => {
        const smartCardVal = loan.verification?.smartCardNumber || customerObj?.smartCardNumber || '';
        const aadhaarVal = loan.verification?.aadharNumber || customerObj?.aadharNumber || '';
        const voterIdVal = loan.verification?.voterIdNumber || customerObj?.voterIdNumber || '';
        const panVal = loan.verification?.panNumber || customerObj?.panNumber || '';
        const hasAllFourKyc = Boolean(smartCardVal && aadhaarVal && voterIdVal && panVal);
        const isPostVerifyStatus = ['VERIFIED', 'APPROVED', 'DISBURSED', 'ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'].includes(loan.status);
        const isKycVerified =
          loan.verification?.status === 'SUBMITTED' ||
          loan.verification?.status === 'APPROVED' ||
          loan.status === 'VERIFIED' ||
          hasAllFourKyc ||
          (isPostVerifyStatus && Boolean(aadhaarVal));
        const verifiedByLabel =
          loan.verification?.verifiedByName ||
          loan.verification?.verifiedBy?.name ||
          loan.approvedBy?.name ||
          loan.assignedStaffName ||
          '';
        const guardianText = formatGuardianDisplay(
          loan.spouseName || customerObj?.spouseName,
          loan.guardianRelation || customerObj?.guardianRelation
        );
        const nomineeNameVal = loan.nomineeName || customerObj?.nomineeName;
        const nomineeRelVal = loan.nomineeRelationship || customerObj?.nomineeRelationship || 'Spouse';
        const areaText = customerObj?.area || loan.area || '';
        const addressDisplay = customerObj?.address
          ? (areaText ? `${customerObj.address}, ${areaText}` : customerObj.address)
          : (areaText || '—');

        return (
          <div className="bg-[#ffffff] p-5 rounded-2xl border border-[#cde0d3] shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-[#dcebe0] pb-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-amber-700" />
                <h3 className="text-xs font-black text-stone-900 uppercase tracking-wider">
                  Field KYC Identity Verification Details
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <AadhaarUidaiLinkButton aadhaar={aadhaarVal} phone={loan.customerPhone || customerObj?.phone} />
                <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                  isKycVerified
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-900'
                }`}>
                  {isKycVerified
                    ? (verifiedByLabel ? `Verified by ${verifiedByLabel}` : 'KYC Verified')
                    : 'Verification Pending'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="bg-[#f2f8f4] p-2.5 rounded-xl border border-[#dcebe0]">
                <p className="text-[10px] font-bold text-stone-500 uppercase">1. Smart Card Number</p>
                <p className="font-mono font-bold text-stone-900 text-sm mt-0.5">
                  {smartCardVal || 'Pending'}
                </p>
              </div>
              <div className="bg-[#f2f8f4] p-2.5 rounded-xl border border-[#dcebe0]">
                <p className="text-[10px] font-bold text-stone-500 uppercase">2. Aadhaar Number</p>
                <p className="font-mono font-bold text-stone-900 text-sm mt-0.5">
                  {aadhaarVal || 'Pending'}
                </p>
              </div>
              <div className="bg-[#f2f8f4] p-2.5 rounded-xl border border-[#dcebe0]">
                <p className="text-[10px] font-bold text-stone-500 uppercase">3. Voter ID Number</p>
                <p className="font-mono font-bold text-stone-900 text-sm mt-0.5">
                  {voterIdVal || 'Pending'}
                </p>
              </div>
              <div className="bg-[#f2f8f4] p-2.5 rounded-xl border border-[#dcebe0]">
                <p className="text-[10px] font-bold text-stone-500 uppercase">4. PAN Number</p>
                <p className="font-mono font-bold text-stone-900 text-sm mt-0.5">
                  {panVal || 'Pending'}
                </p>
              </div>
            </div>

            {/* Family, Nominee & Residential Address / Location */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs pt-2 border-t border-[#dcebe0]">
              <div className="bg-[#f2f8f4] p-3 rounded-xl border border-[#cde0d3]">
                <span className="text-[10px] font-bold text-stone-500 uppercase block mb-1">Spouse / Father Name</span>
                <span className="font-bold text-stone-900 text-sm">
                  {guardianText || '—'}
                </span>
              </div>
              <div className="bg-[#f2f8f4] p-3 rounded-xl border border-[#cde0d3]">
                <span className="text-[10px] font-bold text-stone-500 uppercase block mb-1">Nominee &amp; Relationship</span>
                <span className="font-bold text-stone-900 text-sm">
                  {nomineeNameVal ? `${nomineeNameVal} (${nomineeRelVal})` : '—'}
                </span>
              </div>
              <div className="bg-[#f2f8f4] p-3 rounded-xl border border-[#cde0d3]">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-[10px] font-bold text-stone-500 uppercase">Residential Address &amp; Location</span>
                  {canEditCustomerLoc && customerObj && (
                    <button
                      type="button"
                      onClick={() => setLocationModalCustomer(customerObj)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300 transition cursor-pointer"
                      title="Edit customer location by typing coordinates or using GPS"
                    >
                      <Edit3 className="w-2.5 h-2.5" />
                      <span>{customerObj?.location?.lat != null ? 'Edit Location' : 'Add Location'}</span>
                    </button>
                  )}
                </div>
                <span className="font-medium text-stone-800 text-xs block">
                  {addressDisplay}
                </span>
                {customerObj?.location?.lat != null && customerObj?.location?.lng != null && (
                  <div className="mt-1.5 flex items-center gap-2">
                    <a
                      href={buildGoogleMapsUrl(customerObj.location)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[11px] font-bold transition"
                      title={`Open Location (${Number(customerObj.location.lat).toFixed(5)}, ${Number(customerObj.location.lng).toFixed(5)})`}
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      <span className="font-mono">{Number(customerObj.location.lat).toFixed(5)}, {Number(customerObj.location.lng).toFixed(5)}</span>
                    </a>
                  </div>
                )}
              </div>
            </div>

            {loan.verification?.remarks && (
              <div className="p-3 bg-[#edf5ef] rounded-xl border border-[#cde0d3] text-xs">
                <span className="font-bold text-[#164b29]">Field Staff Observations: </span>
                <span className="text-stone-700 font-medium italic">"{loan.verification.remarks}"</span>
              </div>
            )}
          </div>
        );
      })()}

      {/* Financial Account Summary Cards */}
      <div className={`grid grid-cols-2 ${loan.earlySettlementDiscount > 0 ? 'md:grid-cols-5' : 'md:grid-cols-4'} gap-4`}>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
          <p className="text-[10px] uppercase font-semibold text-slate-400">Principal Disbursed</p>
          <p className="text-xl font-bold text-slate-900 mt-1">₹{loan.principal?.toLocaleString('en-IN')}</p>
          <p className="text-xs text-slate-500 mt-0.5">Interest: ₹{loan.interestAmount} ({loan.interestRate}%)</p>
        </div>
        {loan.earlySettlementDiscount > 0 && (
          <div className="bg-purple-50/70 p-4 rounded-xl border border-purple-200 shadow-xs">
            <p className="text-[10px] uppercase font-bold text-purple-700">Interest Discount (Remark)</p>
            <p className="text-xl font-bold text-purple-900 mt-1">₹{loan.earlySettlementDiscount.toLocaleString('en-IN')}</p>
            <p className="text-xs text-purple-600 mt-0.5">Debited to Expenses • Full Interest Collected</p>
          </div>
        )}
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
          <p className="text-[10px] uppercase font-semibold text-slate-400">Total Contractual</p>
          <p className="text-xl font-bold text-slate-900 mt-1">₹{loan.totalPayable?.toLocaleString('en-IN')}</p>
          <p className="text-xs text-slate-500 mt-0.5">
            {loan.savingsAmount > 0 && (loan.status === 'CLOSED' || loan.status === 'SETTLED' || (loan.totalPayable || 0) <= (loan.principal || 0) + (loan.interestAmount || 0))
              ? `₹${loan.savingsAmount.toLocaleString('en-IN')} Savings collected & returned/adjusted`
              : `Includes ₹${(loan.savingsAmount || 0).toLocaleString('en-IN')} Savings • Doc Charges: ₹${(loan.docCharges || 0).toLocaleString('en-IN')}`}
          </p>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
          <p className="text-[10px] uppercase font-semibold text-slate-400">Total Repaid</p>
          <p className="text-xl font-bold text-emerald-600 mt-1">₹{totalPaid.toLocaleString('en-IN')}</p>
          <p className="text-xs text-slate-500 mt-0.5">
            {((totalPaid / (loan.totalPayable || 1)) * 100).toFixed(1)}% repaid
          </p>
        </div>
        <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
          <p className="text-[10px] uppercase font-semibold text-slate-400">Outstanding Balance</p>
          <p className="text-xl font-bold text-rose-600 mt-1">₹{outstandingTotal.toLocaleString('en-IN')}</p>
          <p className="text-xs text-slate-500 mt-0.5">{loan.tenureWeeks} Total Installments</p>
        </div>
      </div>

      {/* On-Time Payment %, Last Paid Date & 1-Tap Customer Messaging */}
      <div className="bg-[#f4faf6] px-4 py-3 rounded-xl border border-[#cde0d3] shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <span className="text-[10px] font-bold text-stone-500 uppercase tracking-wider block">On-Time Payment %</span>
            <span className="font-mono font-black text-emerald-800 text-sm">
              {formatOnTimeDisplay(loan.onTimeStats)}
            </span>
          </div>
          <div className="h-7 w-px bg-[#cde0d3] hidden sm:block" />
          <div>
            <span className="text-[10px] font-bold text-stone-500 uppercase tracking-wider block">Last Paid Date</span>
            <span className="font-mono font-bold text-stone-900 text-sm">
              {loan.lastPaidDate
                ? `${new Date(loan.lastPaidDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' })}${loan.lastPaidAmount ? ` • ₹${Number(loan.lastPaidAmount).toLocaleString('en-IN')}` : ''}`
                : 'No payment recorded'}
            </span>
          </div>
        </div>
        <CustomerContactActions
          phone={customerObj?.phone}
          branchId={String(loan.branchId?._id || loan.branchId || '')}
          kind={
            loan.status === 'CLOSED' || loan.status === 'SETTLED' || outstandingTotal <= 0
              ? 'LOAN_CLOSED'
              : loan.status === 'BAD_DEBT'
              ? 'BAD_DEBT'
              : loan.status === 'CLOSED_OD'
              ? 'OVERDUE'
              : loan.status === 'LIVE_OD'
              ? 'PENDING'
              : 'BALANCE'
          }
          payload={{
            customerName: customerObj?.name || loan.customerName || 'Customer',
            loanNumber: loan.loanNumber,
            groupName: loan.groupId?.name || loan.groupName,
            paidTotal: totalPaid,
            amount: outstandingTotal > 0 ? outstandingTotal : totalPaid,
            balanceRemaining: outstandingTotal,
            savingsAmount: loan.savingsAmount || 0,
            lastPaidDate: loan.lastPaidDate
              ? new Date(loan.lastPaidDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' })
              : undefined,
            dateText: loan.closedDate
              ? new Date(loan.closedDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' })
              : loan.lastPaidDate
              ? new Date(loan.lastPaidDate).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' })
              : undefined,
            onTimePercent: formatOnTimeDisplay(loan.onTimeStats),
            statusLabel: formatLoanStatusLabel(loan.status)
          }}
        />
      </div>

      {/* Installment Schedule */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <Clock className="w-4 h-4 text-brand-600" />
            <span>Graduated Repayment Schedule ({installments.length} {isMonthlyLoan(loan) ? 'Months' : 'Weeks'})</span>
          </h3>
          {loan.savingsAmount > 0 && (loan.status === 'CLOSED' || loan.status === 'SETTLED') && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-[11px] font-semibold text-indigo-800">
              <span>
                Savings Collected: ₹{installments.reduce((s: number, i: any) => s + (Number(i.allocatedSavings) || 0), 0).toLocaleString('en-IN')}
                {' • '}
                {(loan.status === 'CLOSED' || loan.status === 'SETTLED' || (loan.totalPayable || 0) <= (loan.principal || 0) + (loan.interestAmount || 0))
                  ? `Returned/Adjusted at Closure: ₹${loan.savingsAmount.toLocaleString('en-IN')}`
                  : `Returnable on Full Cycle: ₹${loan.savingsAmount.toLocaleString('en-IN')}`}
              </span>
            </span>
          )}
        </div>
        <div className="overflow-x-auto overflow-y-auto max-h-96">
          <table className="w-full min-w-[700px] text-left text-[11px] table-auto">
            <thead className="bg-slate-100 sticky top-0 text-slate-600 text-[10px] font-semibold uppercase tracking-wide border-b border-slate-200 z-10">
              <tr>
                <SortableTh label={getInstallmentUnits(loan).shortAbbr} sortKey="installmentNumber" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" />
                <SortableTh label="Due Date" sortKey="dueDate" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" />
                <SortableTh label="Collected Date" sortKey="paidDate" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" />
                <SortableTh label="Expected" sortKey="expectedAmount" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                <SortableTh label="Principal" sortKey="allocatedPrincipal" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                <SortableTh label="Interest" sortKey="allocatedInterest" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                <SortableTh label="Savings" sortKey="allocatedSavings" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                <SortableTh label="Paid" sortKey="paidAmount" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                <SortableTh label="Balance" sortKey="balanceAmount" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                <SortableTh label="Status" sortKey="status" sortState={instSortState} onSort={toggleInstSort} align="right" className="!px-2 py-2 whitespace-nowrap" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {installments.map((inst: any) => {
                const displayStatus = formatInstallmentStatusLabel(inst.status, inst.dueDate, isLastLoanInstCrossed);
                const instPayments = paymentsByInstallment[String(inst._id)] || [];
                const hasMulti = instPayments.length > 1;
                const isExpanded = !collapsedRows[String(inst._id)];
                return (
                <React.Fragment key={inst._id}>
                <tr className={`transition ${hasMulti ? 'bg-amber-50/30 hover:bg-amber-50/50 dark:bg-amber-950/20' : 'hover:bg-slate-50/80'}`}>
                  <td className="px-2 py-2 font-mono font-bold text-slate-700 whitespace-nowrap">
                    <div className="flex items-center gap-1">
                      {hasMulti && (
                        <button
                          type="button"
                          onClick={() => setCollapsedRows((prev) => ({ ...prev, [String(inst._id)]: !prev[String(inst._id)] }))}
                          className="p-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-950 transition cursor-pointer"
                          title={isExpanded ? 'Hide partial payments' : 'Show partial payments'}
                        >
                          {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                        </button>
                      )}
                      <span>{getInstallmentUnits(loan).shortCode}{inst.installmentNumber}</span>
                    </div>
                  </td>
                  <td className="px-2 py-2 text-slate-600 font-mono whitespace-nowrap">
                    {new Date(inst.dueDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                  </td>
                  <td className="px-2 py-2 font-mono whitespace-nowrap">
                    {hasMulti ? (
                      <div className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-1">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-black bg-amber-200 text-amber-950 border border-amber-300">
                            {instPayments.length} Collections
                          </span>
                          <button
                            type="button"
                            onClick={() => setCollapsedRows((prev) => ({ ...prev, [String(inst._id)]: !prev[String(inst._id)] }))}
                            className="text-[10px] font-bold text-amber-800 hover:underline cursor-pointer"
                          >
                            {isExpanded ? 'Hide' : 'Show'}
                          </button>
                        </div>
                        {inst.paidDate && ((inst.paidAmount || 0) > 0 || inst.status === 'WAIVED' || inst.status === 'DISCOUNT' || (inst.status === 'PAID' && (inst.expectedAmount || 0) <= 0)) && (
                          <span className="text-[10px] text-emerald-700 font-medium">
                            Latest: {formatCollectedDateTime(inst.paidDate, inst.paidCreatedAt)}
                          </span>
                        )}
                      </div>
                    ) : inst.paidDate && ((inst.paidAmount || 0) > 0 || inst.status === 'WAIVED' || inst.status === 'DISCOUNT' || (inst.status === 'PAID' && (inst.expectedAmount || 0) <= 0)) ? (
                      <span className="text-emerald-700 font-medium">{formatCollectedDateTime(inst.paidDate, inst.paidCreatedAt)}</span>
                    ) : (
                      <span className="text-slate-400 dark:text-stone-500">—</span>
                    )}
                  </td>
                  <td className="px-2 py-2 font-bold text-slate-800 whitespace-nowrap">₹{inst.expectedAmount}</td>
                  <td className="px-2 py-2 text-slate-500 whitespace-nowrap">₹{inst.allocatedPrincipal}</td>
                  <td className="px-2 py-2 text-slate-500 whitespace-nowrap">₹{inst.allocatedInterest}</td>
                  <td className="px-2 py-2 text-slate-500 whitespace-nowrap">₹{inst.allocatedSavings}</td>
                  <td className="px-2 py-2 text-emerald-600 font-semibold whitespace-nowrap">₹{inst.paidAmount}</td>
                  <td className="px-2 py-2 text-rose-600 font-semibold whitespace-nowrap">₹{inst.balanceAmount}</td>
                  <td className="px-2 py-2 text-right whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold ${
                      displayStatus === 'PAID' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
                      displayStatus === 'BAD_DEBT' || displayStatus === 'BAD DEBTS' ? 'bg-purple-100 text-purple-900 border border-purple-300 font-black' :
                      displayStatus === 'OVERDUE' ? 'bg-rose-100 text-rose-800 border border-rose-300 font-black' :
                      displayStatus === 'PENDING' ? 'bg-amber-100 text-amber-900 border border-amber-300 font-black' :
                      displayStatus === 'PARTIAL' ? 'bg-amber-100 text-amber-800 border border-amber-300' :
                      displayStatus === 'DISCOUNT' ? 'bg-purple-100 text-purple-800 border border-purple-300 font-black' :
                      displayStatus === 'WAIVED' ? 'bg-indigo-100 text-indigo-800 border border-indigo-200' :
                      displayStatus === 'UPCOMING' ? 'bg-sky-200 text-sky-900 border border-sky-300 dark:bg-sky-900/70 dark:text-sky-200 dark:border-sky-600' :
                      'bg-slate-100 text-slate-600 border border-slate-300'
                    }`} title={inst.remarks || undefined}>
                      {displayStatus === 'PAID' && <CheckCircle2 className="w-2.5 h-2.5" />}
                      <span>{displayStatus}</span>
                    </span>
                  </td>
                </tr>
                {hasMulti && isExpanded && instPayments.map((p: any, pIdx: number) => {
                  const hasPortions = (p.principalPortion || 0) > 0 || (p.interestPortion || 0) > 0 || (p.savingsPortion || 0) > 0;
                  return (
                    <tr
                      key={p._id || `${inst._id}-part-${pIdx}`}
                      className="bg-amber-50/40 hover:bg-amber-100/40 dark:bg-amber-950/30 text-[11px] transition"
                    >
                      <td className="px-2 py-1.5 pl-5 font-mono font-bold text-amber-950 dark:text-amber-200 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <span className="text-amber-600 font-black">↳</span>
                          <span className="px-1.5 py-0.5 rounded bg-amber-200/80 text-[10px] font-black text-amber-950">
                            Part {pIdx + 1}
                          </span>
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-slate-400 font-mono whitespace-nowrap">
                        {new Date(inst.dueDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                      </td>
                      <td className="px-2 py-1.5 font-mono whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="text-emerald-700 font-semibold">
                            {formatCollectedDateTime(p.paymentDate, p.createdAt, { isSynthetic: Boolean(p.isSyntheticLedger) })}
                          </span>
                          <span className="text-[9px] font-black uppercase bg-stone-100 text-stone-700 px-1 py-0.5 rounded border border-stone-200">
                            {p.paymentMethod || 'CASH'}
                          </span>
                          {p.receiptNumber && (
                            <span className="text-[10px] text-amber-900 font-semibold">
                              {p.receiptNumber}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-2 py-1.5 text-slate-400 whitespace-nowrap">—</td>
                      <td className="px-2 py-1.5 text-slate-500 whitespace-nowrap">
                        {hasPortions || !p.isSyntheticLedger ? `₹${(p.principalPortion || 0).toLocaleString('en-IN')}` : '—'}
                      </td>
                      <td className="px-2 py-1.5 text-slate-500 whitespace-nowrap">
                        {hasPortions || !p.isSyntheticLedger ? `₹${(p.interestPortion || 0).toLocaleString('en-IN')}` : '—'}
                      </td>
                      <td className="px-2 py-1.5 text-slate-500 whitespace-nowrap">
                        {hasPortions || !p.isSyntheticLedger ? `₹${(p.savingsPortion || 0).toLocaleString('en-IN')}` : '—'}
                      </td>
                      <td className="px-2 py-1.5 text-emerald-700 font-bold whitespace-nowrap">
                        ₹{(p.amount || 0).toLocaleString('en-IN')}
                      </td>
                      <td className="px-2 py-1.5 text-slate-400 whitespace-nowrap">—</td>
                      <td className="px-2 py-1.5 text-right whitespace-nowrap">
                        <span
                          className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300"
                          title={p.remarks || `Part ${pIdx + 1} collection`}
                        >
                          COLLECTED
                        </span>
                      </td>
                    </tr>
                  );
                })}
                </React.Fragment>
                );
              })}
              {Number(loan.earlySettlementDiscount || 0) > 0 && (() => {
                const settlementPayment = payments.find(
                  (p: any) => /Early Settlement/i.test(p.remarks || '') || p.paymentMethod === 'SETTLEMENT'
                );
                const settlementDateRaw = loan.closedDate || settlementPayment?.paymentDate || settlementPayment?.createdAt;
                const settlementDateStr = settlementDateRaw
                  ? new Date(settlementDateRaw).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })
                  : '';
                return (
                  <tr className="bg-purple-50 dark:bg-purple-950/60 border-t-2 border-purple-300 dark:border-purple-600 font-bold">
                    <td className="px-2 py-2.5 font-mono font-black text-purple-900 dark:text-purple-200 whitespace-nowrap">NOTE</td>
                    <td colSpan={3} className="px-2 py-2.5 text-purple-950 dark:text-purple-100 font-extrabold">
                      Interest Discount Remark (Early Loan Closure{settlementDateStr ? ` on ${settlementDateStr}` : ''}) — ₹{Number(loan.earlySettlementDiscount).toLocaleString('en-IN')} recorded as Expense (Full Contractual Interest Collected)
                    </td>
                    <td className="px-2 py-2.5 text-slate-500 dark:text-stone-400 whitespace-nowrap">₹0</td>
                    <td className="px-2 py-2.5 text-slate-500 dark:text-stone-400 whitespace-nowrap">₹0</td>
                    <td className="px-2 py-2.5 text-slate-500 dark:text-stone-400 whitespace-nowrap">₹0</td>
                    <td className="px-2 py-2.5 text-slate-500 dark:text-stone-400 whitespace-nowrap">₹0</td>
                    <td className="px-2 py-2.5 text-slate-700 dark:text-stone-300 font-bold whitespace-nowrap">₹0</td>
                    <td className="px-2 py-2.5 text-right whitespace-nowrap">
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-black bg-purple-100 text-purple-900 dark:bg-purple-900/90 dark:text-purple-100 border border-purple-300 dark:border-purple-500 shadow-2xs">
                        EXPENSE: ₹{Number(loan.earlySettlementDiscount).toLocaleString('en-IN')}
                      </span>
                    </td>
                  </tr>
                );
              })()}
            </tbody>
          </table>
        </div>
      </div>

      {/* Payment & Collection History (Repayment Collections) */}
      <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
        <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex items-center justify-between">
          <h3 className="text-sm font-black text-stone-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
            <span>Repayment Collections — Cycle {loan.cycle || 1} ({payments.length})</span>
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
              <tr>
                <SortableTh label="Payment Date" sortKey="paymentDate" sortState={paySortState} onSort={togglePaySort} className="py-2.5" defaultDir="desc" />
                <SortableTh label="Amount Collected" sortKey="amount" sortState={paySortState} onSort={togglePaySort} className="py-2.5" defaultDir="desc" />
                <SortableTh label="Method" sortKey="paymentMethod" sortState={paySortState} onSort={togglePaySort} className="py-2.5" />
                <SortableTh label="Receipt #" sortKey="receiptNumber" sortState={paySortState} onSort={togglePaySort} className="py-2.5" />
                <SortableTh label="Collector" sortKey="collector" sortState={paySortState} onSort={togglePaySort} className="py-2.5" />
                <SortableTh label="Notes / Status" sortKey="remarks" sortState={paySortState} onSort={togglePaySort} className="py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0]">
              {payments.length > 0 ? (
                payments.map((p: any) => (
                  <tr key={p._id} className="hover:bg-[#f2f8f4] transition">
                    <td className="px-4 py-2.5 text-stone-700 font-mono font-medium whitespace-nowrap">
                      {formatCollectedDateTime(p.paymentDate || p.createdAt, p.createdAt, {
                        style: 'short',
                        isSynthetic: Boolean(p.isSyntheticLedger)
                      })}
                    </td>
                    <td className={`px-4 py-2.5 font-bold ${p.paymentMethod === 'DISCOUNT' ? 'text-purple-700 font-black' : 'text-emerald-700'}`}>
                      ₹{p.amount?.toLocaleString('en-IN')}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                        p.paymentMethod === 'DISCOUNT'
                          ? 'bg-purple-100 text-purple-900 border-purple-300'
                          : 'bg-[#edf5ef] text-[#164b29] border-[#cde0d3]'
                      }`}>
                        {p.paymentMethod}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-stone-600 font-medium">{p.receiptNumber || '-'}</td>
                    <td className="px-4 py-2.5 text-stone-700 font-medium">
                      {p.collectorId?.name || p.collectorName || loan?.assignedStaffId?.name || loan?.assignedStaffName || loan?.groupId?.staffName || 'Branch Staff'}
                    </td>
                    <td className={`px-4 py-2.5 ${p.paymentMethod === 'DISCOUNT' ? 'text-purple-900 font-bold not-italic' : 'text-stone-600 italic'}`}>
                      {p.isReversed ? (
                        <span className="text-rose-600 font-bold not-italic">REVERSED</span>
                      ) : (
                        p.remarks || 'Master Ledger Repayment'
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="text-center py-8 text-stone-400">
                    No collection receipts recorded for this loan yet
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Early Settlement Modal with Manual Discount Entry & Savings Refund Breakdown */}
      {isSettleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-3 sm:p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-lg w-full max-h-[92vh] flex flex-col p-6 shadow-2xl border border-emerald-900/30 my-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3 shrink-0">
              <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                <Calculator className="w-5 h-5 text-amber-700" />
                <span>Pre Close & Account Closure</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsSettleModalOpen(false)}
                className="text-stone-400 hover:text-stone-700 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Scrollable Modal Content */}
            <div className="overflow-y-auto space-y-4 my-2 pr-1">
              {/* Financial Overview Card */}
              <div className="bg-[#f5faf6] border border-[#cde0d3] rounded-xl p-4 space-y-3.5 text-xs">
              <div className="flex items-center justify-between border-b border-[#dcebe0] pb-2">
                <span className="text-stone-600 font-bold">Elapsed Duration:</span>
                <span className="font-bold text-stone-900 font-mono">
                  {quote?.elapsedWeeks ?? 0} of {loan.tenureWeeks || 0} {isMonthlyLoan(loan) ? 'Months' : 'Weeks'}
                </span>
              </div>

              {/* Total Balance Due */}
              <div className="flex items-center justify-between border-b border-[#dcebe0] pb-2">
                <div>
                  <span className="text-stone-800 font-bold block">Total Balance Due</span>
                  <span className="text-[10px] text-stone-500 font-medium">All remaining principal, interest & dues</span>
                </div>
                <span className="font-mono font-black text-base text-rose-800">
                  ₹{(quote?.outstandingTotal ?? outstandingTotal ?? 0).toLocaleString('en-IN')}
                </span>
              </div>

              {/* Total Savings Amount */}
              <div className="flex items-center justify-between border-b border-[#dcebe0] pb-2">
                <div>
                  <span className="text-stone-800 font-bold block">Total Savings Amount</span>
                  <span className="text-[10px] text-stone-500 font-medium">Refunded to customer upon closing loan</span>
                </div>
                <span className="font-mono font-bold text-sm text-emerald-700">
                  ₹{(loan?.savingsAmount ?? quote?.savingsAmount ?? 0).toLocaleString('en-IN')}
                </span>
              </div>

              {/* Manual Discount Entry */}
              <div className="bg-white p-3 rounded-xl border border-amber-300 shadow-2xs space-y-1.5">
                <label className="block font-bold text-[#164b29] text-xs">
                  Discount Amount to Record as Expense (₹)
                </label>
                <p className="text-[11px] text-stone-500 font-medium">
                  Full contractual amount will be marked collected; any discount entered here will automatically be booked as an Interest Discount Expense.
                </p>
                <div className="relative mt-1">
                  <span className="absolute left-3 top-2 font-bold text-stone-400">₹</span>
                  <input
                    type="number"
                    min={0}
                    max={quote?.outstandingTotal ?? outstandingTotal ?? 0}
                    value={manualDiscount || ''}
                    placeholder="0 (No discount)"
                    onChange={(e) => {
                      const maxDue = quote?.outstandingTotal ?? outstandingTotal ?? 0;
                      const val = Math.max(0, parseFloat(e.target.value) || 0);
                      setManualDiscount(maxDue > 0 ? Math.min(val, maxDue) : val);
                    }}
                    className="w-full pl-8 pr-3 py-2 bg-[#ffffff] border border-[#cde0d3] rounded-xl font-mono font-black text-stone-900 text-sm focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              {/* 2-Way Savings Return Option */}
              {(loan?.savingsAmount ?? quote?.savingsAmount ?? 0) > 0 && (loan?.totalPayable || 0) > (loan?.principal || 0) + (loan?.interestAmount || 0) && (() => {
                const savAmt = loan?.savingsAmount ?? quote?.savingsAmount ?? 0;
                return (
                  <div className="space-y-1.5 p-2.5 rounded-xl bg-amber-50/70 dark:bg-[#173122] border border-amber-200 dark:border-emerald-800/60">
                    <p className="text-[11px] font-black text-amber-950 dark:text-amber-300 uppercase tracking-wider">
                      Customer Savings Handling (₹{savAmt.toLocaleString('en-IN')})
                    </p>
                    <div className="grid grid-cols-1 gap-1.5 text-xs">
                      {([
                        {
                          val: 'RETURN_NOW' as const,
                          title: 'Savings returned to Customer',
                          desc: `Customer pays full balance; ₹${savAmt.toLocaleString('en-IN')} savings returned & booked in Cashbook.`
                        },
                        {
                          val: 'HOLD' as const,
                          title: 'Savings Not returned to Customer',
                          desc: `Customer pays full balance; ₹${savAmt.toLocaleString('en-IN')} savings held & shown in Loans -> Savings Pending Return.`
                        }
                      ]).map((opt) => (
                        <label
                          key={opt.val}
                          className={`flex items-start gap-2 p-2 rounded-lg border cursor-pointer transition ${
                            savingsReturnOption === opt.val
                              ? 'bg-white dark:bg-[#112419] border-emerald-600 dark:border-emerald-500 shadow-2xs'
                              : 'bg-white/50 dark:bg-[#0d1c13]/80 border-amber-200/70 dark:border-emerald-900/60 hover:bg-white dark:hover:bg-[#152b1e]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="savingsReturnOption"
                            checked={savingsReturnOption === opt.val}
                            onChange={() => setSavingsReturnOption(opt.val)}
                            className="mt-0.5 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                          />
                          <div>
                            <span className="font-bold text-stone-900 dark:text-stone-100 block">{opt.title}</span>
                            <span className="text-[10px] text-stone-600 dark:text-stone-300 block">{opt.desc}</span>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {/* Total Settlement Amount */}
              {(() => {
                const totalBalance = quote?.outstandingTotal ?? outstandingTotal ?? 0;
                const savingsIncludedInPayable = (loan?.totalPayable || 0) > (loan?.principal || 0) + (loan?.interestAmount || 0);
                const savingsRefund = savingsIncludedInPayable ? (loan?.savingsAmount ?? quote?.savingsAmount ?? 0) : 0;
                const discountVal = Math.min(totalBalance, Math.max(0, manualDiscount || 0));
                const netPayoffAmount = Math.max(0, totalBalance - discountVal);

                return (
                  <div className="bg-[#163322] p-3.5 rounded-xl border border-emerald-800/60 text-center shadow-xs">
                    <p className="text-[11px] font-bold text-amber-300 uppercase tracking-wider">
                      Total Pre Close Payoff Amount
                    </p>
                    <p className="text-2xl font-black text-amber-400 mt-0.5 font-mono">
                      ₹{netPayoffAmount.toLocaleString('en-IN')}
                    </p>
                    {!savingsIncludedInPayable ? (
                      <p className="text-[10px] text-amber-200/80 mt-1">
                        (₹{totalBalance.toLocaleString('en-IN')} Due - ₹{discountVal.toLocaleString('en-IN')} Discount)
                      </p>
                    ) : savingsReturnOption === 'HOLD' ? (
                      <p className="text-[10px] text-amber-200/80 mt-1">
                        (₹{totalBalance.toLocaleString('en-IN')} Due - ₹{discountVal.toLocaleString('en-IN')} Discount • ₹{savingsRefund.toLocaleString('en-IN')} savings held for later return)
                      </p>
                    ) : (
                      <p className="text-[10px] text-amber-200/80 mt-1">
                        (₹{totalBalance.toLocaleString('en-IN')} Due - ₹{discountVal.toLocaleString('en-IN')} Discount • Plus ₹{savingsRefund.toLocaleString('en-IN')} savings handed back now)
                      </p>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="space-y-3 text-xs">
              <button
                type="button"
                onClick={() => {
                  const tag = 'Closed loan without collecting savings';
                  setSettleRemarks((prev) => {
                    const clean = prev.trim();
                    if (clean.toLowerCase().includes(tag.toLowerCase())) return prev;
                    return clean ? `${clean} — ${tag}` : tag;
                  });
                }}
                className={`w-full px-3 py-2 rounded-xl border text-xs font-bold transition cursor-pointer flex items-center justify-center gap-1.5 ${
                  settleRemarks.toLowerCase().includes('closed loan without collecting savings')
                    ? 'bg-emerald-50 border-emerald-500 text-emerald-900 dark:bg-emerald-950/50 dark:border-emerald-500 dark:text-emerald-200'
                    : 'bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-950 dark:bg-stone-800 dark:hover:bg-stone-700 dark:border-amber-700/60 dark:text-amber-200'
                }`}
              >
                <span>Add remark only Closed loan without collecting savings</span>
              </button>
              <div>
                <label className="block font-bold text-stone-800 mb-1">Payment Method</label>
                <select
                  value={settleMethod}
                  onChange={(e) => setSettleMethod(e.target.value as any)}
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600 shadow-2xs"
                >
                  <option value="CASH">CASH (Vault)</option>
                  <option value="BANK_TRANSFER">BANK TRANSFER (Current Account)</option>
                </select>
                {settleMethod === 'BANK_TRANSFER' && (() => {
                  const loanBranchId = String(loan?.branchId?._id || loan?.branchId || selectedBranchId || '');
                  const branchObj = branches.find((b: any) => String(b._id) === loanBranchId);
                  const cas = branchObj?.currentAccounts || [];
                  if (cas.length === 0) return null;
                  return (
                    <select
                      value={settleCaId || String(cas[0]._id || cas[0].accountNumber || '')}
                      onChange={(e) => setSettleCaId(e.target.value)}
                      className="mt-2 w-full px-3 py-2 bg-blue-50/70 border border-blue-300 rounded-xl font-bold text-xs text-blue-950 focus:outline-none"
                    >
                      {cas.map((ca: any, idx: number) => (
                        <option key={ca._id || idx} value={String(ca._id || ca.accountNumber)}>
                          {ca.label || `CA #${idx + 1}`} — ****{String(ca.accountNumber || '').slice(-4)} (₹{Number(ca.balance || 0).toLocaleString('en-IN')})
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </div>
              {settleMethod === 'CASH' && user?.role !== 'COLLECTION_STAFF' && (() => {
                const assignedStaffLbl = loan?.assignedStaffName || loan?.groupId?.staffName || 'Assigned Staff';
                return (
                  <div className="p-3 rounded-xl bg-[#f4faf6] dark:bg-[#0d1d14] border border-[#cde0d3] space-y-2">
                    <label className="block text-[11px] font-black text-stone-900 dark:text-stone-200 uppercase tracking-wider">
                      Payoff Cash Collected / Held By *
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setSettleCollectionSource('BRANCH_VAULT')}
                        className={`text-left px-3 py-2 rounded-lg border text-xs transition cursor-pointer ${
                          settleCollectionSource === 'BRANCH_VAULT'
                            ? 'bg-emerald-600 text-white border-emerald-700 font-black shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-800 dark:text-stone-200 border-[#cde0d3] hover:bg-[#edf5ef] font-semibold'
                        }`}
                      >
                        <div>Office Vault (Counter)</div>
                        <div className={`text-[10px] ${settleCollectionSource === 'BRANCH_VAULT' ? 'text-emerald-100' : 'text-stone-500'}`}>
                          Direct at office — not in {assignedStaffLbl}&apos;s handover
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSettleCollectionSource('STAFF_HANDOVER')}
                        className={`text-left px-3 py-2 rounded-lg border text-xs transition cursor-pointer ${
                          settleCollectionSource === 'STAFF_HANDOVER'
                            ? 'bg-amber-700 text-white border-amber-800 font-black shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-800 dark:text-stone-200 border-[#cde0d3] hover:bg-[#edf5ef] font-semibold'
                        }`}
                      >
                        <div>With Staff ({assignedStaffLbl})</div>
                        <div className={`text-[10px] ${settleCollectionSource === 'STAFF_HANDOVER' ? 'text-amber-100' : 'text-stone-500'}`}>
                          Included in {assignedStaffLbl}&apos;s handover
                        </div>
                      </button>
                    </div>
                  </div>
                );
              })()}
              {(() => {
                const savingsIncludedInPayable = (loan?.totalPayable || 0) > (loan?.principal || 0) + (loan?.interestAmount || 0);
                const savAmt = loan?.savingsAmount ?? quote?.savingsAmount ?? 0;
                if (!savingsIncludedInPayable || !(savAmt > 0) || savingsReturnOption !== 'RETURN_NOW' || settleMethod !== 'CASH' || user?.role === 'COLLECTION_STAFF') {
                  return null;
                }
                const assignedStaffLbl = loan?.assignedStaffName || loan?.groupId?.staffName || 'Assigned Staff';
                return (
                  <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 space-y-2">
                    <label className="block text-[11px] font-black text-amber-950 dark:text-amber-300 uppercase tracking-wider">
                      Where was ₹{Number(savAmt).toLocaleString('en-IN')} savings cash refunded from? *
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setSettleSavingsSource('BRANCH_VAULT')}
                        className={`text-left px-3 py-2 rounded-lg border text-xs transition cursor-pointer ${
                          settleSavingsSource === 'BRANCH_VAULT'
                            ? 'bg-emerald-600 text-white border-emerald-700 font-black shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-800 dark:text-stone-200 border-[#cde0d3] hover:bg-[#edf5ef] font-semibold'
                        }`}
                      >
                        <div>Settled at Branch Vault (Office)</div>
                        <div className={`text-[10px] ${settleSavingsSource === 'BRANCH_VAULT' ? 'text-emerald-100' : 'text-stone-500'}`}>
                          No impact on {assignedStaffLbl}&apos;s handover
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSettleSavingsSource('STAFF_HANDOVER')}
                        className={`text-left px-3 py-2 rounded-lg border text-xs transition cursor-pointer ${
                          settleSavingsSource === 'STAFF_HANDOVER'
                            ? 'bg-rose-700 text-white border-rose-800 font-black shadow-xs'
                            : 'bg-white dark:bg-[#0d1d14] text-stone-800 dark:text-stone-200 border-[#cde0d3] hover:bg-[#edf5ef] font-semibold'
                        }`}
                      >
                        <div>Collected &amp; Paid by Staff ({assignedStaffLbl})</div>
                        <div className={`text-[10px] ${settleSavingsSource === 'STAFF_HANDOVER' ? 'text-rose-100' : 'text-stone-500'}`}>
                          Payoff + savings refund map to {assignedStaffLbl}
                        </div>
                      </button>
                    </div>
                  </div>
                );
              })()}

              <div>
                <label className="block font-bold text-stone-800 mb-1">Settlement / Closing Date</label>
                <DateInputWithArrows
                  value={settleDate}
                  onChange={setSettleDate}
                  className="w-full"
                />
                <span className="text-[10px] text-stone-500">
                  Specify actual date of collection / loan closure (defaults to today)
                </span>
              </div>
              <div>
                <label className="block font-bold text-stone-800 mb-1">Settlement Remarks</label>
                <input
                  type="text"
                  value={settleRemarks}
                  onChange={(e) => setSettleRemarks(e.target.value)}
                  placeholder="e.g. Early full settlement by customer with negotiated discount"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600 shadow-2xs"
                />
              </div>
            </div>
          </div>

            {/* Sticky Modal Footer */}
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] text-xs shrink-0">
              <button
                onClick={() => setIsSettleModalOpen(false)}
                className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
              >
                Cancel
              </button>
              {canEditLoan ? (
                <button
                  onClick={async () => {
                    const totalBalance = quote?.outstandingTotal ?? outstandingTotal ?? 0;
                    const discountVal = Math.min(totalBalance, Math.max(0, manualDiscount || 0));
                    const netPayoffAmount = Math.max(0, totalBalance - discountVal);
                    const loanBranchId = String(loan?.branchId?._id || loan?.branchId || selectedBranchId || '');
                    const branchObj = branches.find((b: any) => String(b._id) === loanBranchId);
                    const firstCa = branchObj?.currentAccounts?.[0];
                    const savingsIncludedInPayable = (loan?.totalPayable || 0) > (loan?.principal || 0) + (loan?.interestAmount || 0);
                    const savAmt = loan?.savingsAmount ?? quote?.savingsAmount ?? 0;
                    const needsColSource = Boolean(settleMethod === 'CASH' && user?.role !== 'COLLECTION_STAFF');
                    if (needsColSource && !settleCollectionSource) {
                      uiAlert('Please select whether the Pre Close cash payoff was collected at Office Vault or by Assigned Staff.');
                      return;
                    }
                    const needsSavSource = Boolean(savingsIncludedInPayable && savAmt > 0 && savingsReturnOption !== 'HOLD' && settleMethod === 'CASH' && user?.role !== 'COLLECTION_STAFF');
                    if (needsSavSource && !settleSavingsSource) {
                      uiAlert(`Please select whether the ₹${Number(savAmt).toLocaleString('en-IN')} cash savings return was paid from Branch Vault or Staff Handover.`);
                      return;
                    }
                    const chosenCaId = settleMethod === 'BANK_TRANSFER' ? (settleCaId || firstCa?._id || '') : '';
                    const custName = loan.customerId?.name || loan.customerName || 'Customer';
                    const ok = await uiConfirm({
                      title: 'Confirm Pre Close & Loan Settlement?',
                      subtitle: `${custName} • ${formatShortLoanNumber(loan.loanNumber)}`,
                      message: `Are you sure you want to settle and close this loan for ₹${netPayoffAmount.toLocaleString('en-IN')} via ${settleMethod === 'BANK_TRANSFER' ? 'Bank Transfer (Current Account)' : settleMethod} on ${settleDate}?`,
                      details: `${needsColSource ? `Payoff: ${settleCollectionSource === 'STAFF_HANDOVER' ? 'With Staff' : 'Office Vault'} • ` : ''}Discount: ₹${discountVal.toLocaleString('en-IN')} • Savings: ${savingsReturnOption === 'HOLD' ? 'Hold in Vault (Return Later)' : needsSavSource ? `Return Now (${settleSavingsSource === 'STAFF_HANDOVER' ? 'Staff Handover' : 'Branch Vault'})` : 'Return Now to Customer'}`,
                      tone: 'warning',
                      confirmLabel: 'Yes, Pre Close Loan'
                    });
                    if (!ok) return;

                    settleMutation.mutate({
                      paymentMethod: settleMethod,
                      currentAccountId: chosenCaId || undefined,
                      remarks: settleRemarks,
                      discountAmount: discountVal,
                      returnSavings: savingsReturnOption !== 'HOLD',
                      ...(needsColSource ? { collectionSource: settleCollectionSource } : {}),
                      ...(needsSavSource ? { savingsReturnSource: settleSavingsSource } : {}),
                      settlementAmount: netPayoffAmount,
                      settlementDate: settleDate
                    });
                  }}
                  disabled={settleMutation.isPending}
                  className="px-5 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl font-bold shadow-md shadow-emerald-950/20 cursor-pointer disabled:opacity-50"
                >
                  {settleMutation.isPending ? 'Closing Loan...' : 'Confirm Pre Close & Close Loan'}
                </button>
              ) : (
                <div className="px-3 py-1.5 bg-amber-50 border border-amber-300 rounded-xl font-bold text-amber-800 text-xs">
                  🔒 Read-Only Inspection: Pre Close execution requires Edit access for this branch.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Assign / Transfer Staff Modal */}
      {isAssignModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-3 sm:p-4 overflow-y-auto">
          <div className="bg-[#ffffff] dark:bg-[#112419] rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733] my-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] dark:border-[#244733] pb-3">
              <h3 className="text-base font-black text-stone-900 dark:text-stone-100 flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                <span>Transfer / Assign Collection Staff</span>
              </h3>
              <button
                onClick={() => setIsAssignModalOpen(false)}
                className="text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 text-xl font-bold cursor-pointer"
              >
                &times;
              </button>
            </div>

            <div className="text-xs space-y-3">
              <div className="bg-amber-50/80 dark:bg-amber-950/40 p-3.5 rounded-xl border border-amber-200/70 dark:border-emerald-800/60 shadow-xs">
                <p className="font-black text-stone-900 dark:text-amber-100 text-sm">{loan.customerId?.name}</p>
                <p title={loan.loanNumber} className="text-stone-600 dark:text-stone-400 font-medium mt-0.5">Account {formatShortLoanNumber(loan.loanNumber)} • ₹{loan.principal?.toLocaleString('en-IN')}</p>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-100/90 dark:bg-amber-900/60 border border-amber-300 dark:border-amber-700/80 text-[11px] font-bold text-amber-950 dark:text-amber-200 mt-2">
                  <span>Currently assigned:</span>
                  <span className="font-black text-amber-900 dark:text-amber-100">{loan.assignedStaffName || 'Branch Manager'}</span>
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-800 dark:text-stone-200 mb-1">Select Field Collection Staff *</label>
                <select
                  value={selectedStaffId}
                  onChange={(e) => setSelectedStaffId(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-[#09150e] border border-slate-200 dark:border-[#244733] rounded-xl text-stone-900 dark:text-stone-100 font-bold focus:outline-none focus:border-emerald-600 shadow-xs cursor-pointer"
                >
                  <option value="MANAGER" className="dark:bg-[#09150e]">-- Assign to Branch Manager (Self) --</option>
                  {staffUsers.map((st: any) => (
                    <option key={st._id} value={st._id} className="dark:bg-[#09150e]">
                      {st.name} ({st.phone || st.username})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] dark:border-[#244733]">
                <button
                  type="button"
                  onClick={() => setIsAssignModalOpen(false)}
                  className="px-3.5 py-2 border border-[#cde0d3] dark:border-[#244733] rounded-xl text-stone-700 dark:text-stone-300 font-bold hover:bg-[#edf5ef] dark:hover:bg-[#163322] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={assignStaffMutation.isPending || !selectedStaffId}
                  onClick={async () => {
                    const nextStaff =
                      selectedStaffId === 'MANAGER'
                        ? 'Branch Manager (Self)'
                        : (staffUsers.find((st: any) => String(st._id) === String(selectedStaffId))?.name || 'Selected Staff');
                    const custName = loan.customerId?.name || 'Customer';
                    const ok = await uiConfirm({
                      title: 'Transfer Assigned Staff?',
                      subtitle: `${custName} • ${formatShortLoanNumber(loan.loanNumber)}`,
                      message: `Are you sure you want to transfer this loan from ${loan.assignedStaffName || 'Branch Manager'} to ${nextStaff}?`,
                      tone: 'warning',
                      confirmLabel: 'Yes, Transfer Staff'
                    });
                    if (ok) assignStaffMutation.mutate(selectedStaffId);
                  }}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {assignStaffMutation.isPending ? 'Transferring...' : 'Transfer Staff'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Edit Loan Modal (Manager & Admin - All Fields) */}
      {isEditModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span title={loan.loanNumber}>Edit Loan Account: {formatShortLoanNumber(loan.loanNumber)}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update financial amounts, ledger totals, customer contact, route schedule, and assigned staff collector.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsEditModalOpen(false)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editLoanError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {editLoanError}
              </p>
            )}

            <form onSubmit={handleEditLoanSubmit} className="space-y-4 text-xs">
              {/* Section 1: Account & Schedule */}
              <div className="space-y-3">
                <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] border-b border-[#dcebe0] pb-1">
                  1. Loan Identification & Routing
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Loan Account *</label>
                    <input
                      type="text"
                      required
                      value={editLoanForm.loanNumber}
                      placeholder="e.g. LN-26-C0042"
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, loanNumber: e.target.value.toUpperCase() })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold uppercase text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Loan Status *</label>
                    <select
                      value={editLoanForm.status}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, status: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="LIVE_OD">PENDING</option>
                      <option value="CLOSED_OD">OVERDUE</option>
                      <option value="BAD_DEBT">BAD_DEBT</option>
                      <option value="CLOSED">CLOSED</option>
                      <option value="SETTLED">SETTLED</option>
                      <option value="DRAFT">DRAFT</option>
                      <option value="SUBMITTED">SUBMITTED</option>
                      <option value="PENDING_VERIFICATION">PENDING VERIFICATION</option>
                      <option value="VERIFIED">VERIFIED</option>
                      <option value="APPROVED">APPROVED</option>
                      <option value="REJECTED">REJECTED</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Repayment Route Day *</label>
                    <select
                      value={editLoanForm.collectionDay}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditLoanForm({
                          ...editLoanForm,
                          collectionDay: val,
                          repaymentFrequency: val === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY'
                        });
                      }}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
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
                      value={editLoanForm.repaymentFrequency || 'WEEKLY'}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, repaymentFrequency: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="WEEKLY">WEEKLY</option>
                      <option value="MONTHLY">MONTHLY</option>
                      <option value="DAILY">DAILY</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Loan Cycle *</label>
                    <input
                      type="number"
                      required
                      min={1}
                      max={99}
                      value={editLoanForm.cycle || ''}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, cycle: Math.max(1, parseInt(e.target.value) || 1) })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Assigned Staff Collector</label>
                    {(() => {
                      const activeStaffList = (staffUsersData?.users || []).filter(
                        (u: any) => u.active !== false && u.status !== 'INACTIVE'
                      );
                      const resolvedSid =
                        editLoanForm.assignedStaffId ||
                        activeStaffList.find(
                          (u: any) =>
                            String(u.name || '').trim().toLowerCase() ===
                            String(editLoanForm.assignedStaffName || '').trim().toLowerCase()
                        )?._id ||
                        '';
                      return (
                        <select
                          value={resolvedSid || (editLoanForm.assignedStaffName ? '__LEGACY__' : '')}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            if (nextId === '__LEGACY__') return;
                            const matched = activeStaffList.find((u: any) => String(u._id) === nextId);
                            setEditLoanForm({
                              ...editLoanForm,
                              assignedStaffId: nextId,
                              assignedStaffName: matched?.name || ''
                            });
                          }}
                          className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                        >
                          <option value="">-- Unassigned --</option>
                          {!resolvedSid && editLoanForm.assignedStaffName && (
                            <option value="__LEGACY__">{editLoanForm.assignedStaffName} (Unlinked)</option>
                          )}
                          {activeStaffList.map((u: any) => (
                            <option key={u._id} value={u._id}>{u.name}</option>
                          ))}
                        </select>
                      );
                    })()}
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 dark:text-stone-100 mb-1">Loan Product Tier</label>
                    <select
                      value={editLoanForm.productType || ''}
                      onChange={(e) => {
                        const code = e.target.value;
                        const tier = dbTiers.find((p: any) => p.code === code);
                        if (!tier) return;
                        const tp = Number(tier.principal || 0) + Number(tier.interestAmount || 0) + Number(tier.savingsAmount || 0);
                        setEditLoanForm({
                          ...editLoanForm,
                          productType: tier.code,
                          principal: Number(tier.principal || 0),
                          interestAmount: Number(tier.interestAmount || 0),
                          docCharges: Number(tier.docCharges || 0),
                          savingsAmount: Number(tier.savingsAmount || 0),
                          tenureWeeks: Number(tier.tenureWeeks || 0),
                          repaymentFrequency: tier.frequency || editLoanForm.repaymentFrequency || 'WEEKLY',
                          totalPayable: tp,
                          outstandingTotal: Math.max(0, tp - Number(editLoanForm.totalPaid || 0))
                        });
                      }}
                      className="w-full px-3 py-2 bg-white dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                    >
                      {(!editLoanForm.productType || !dbTiers.some((p: any) => p.code === editLoanForm.productType)) && (
                        <option value={editLoanForm.productType || ''}>
                          {editLoanForm.productType && editLoanForm.productType !== 'CUSTOM'
                            ? editLoanForm.productType
                            : `Current Plan (₹${(editLoanForm.principal || 0).toLocaleString('en-IN')})`}
                        </option>
                      )}
                      {dbTiers.map((p: any) => (
                        <option key={p._id || p.code} value={p.code}>
                          ₹{Number(p.principal || 0).toLocaleString('en-IN')} • {p.tenureWeeks}{p.frequency === 'MONTHLY' ? 'M' : 'W'} ({p.name})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 dark:text-stone-100 mb-1">Tenure ({isMonthlyLoan({ ...loan, collectionDay: editLoanForm.collectionDay, repaymentFrequency: editLoanForm.repaymentFrequency }) ? 'Months' : 'Weeks'})</label>
                    <input
                      type="text"
                      readOnly
                      value={`${editLoanForm.tenureWeeks || 0} ${isMonthlyLoan({ ...loan, collectionDay: editLoanForm.collectionDay, repaymentFrequency: editLoanForm.repaymentFrequency }) ? 'Months' : 'Weeks'}`}
                      className="w-full px-3 py-2 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold text-stone-700 dark:text-stone-200 cursor-not-allowed"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Tier Financial Amounts & Read-Only Balance Totals */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dcebe0] dark:border-[#244733] pb-1">
                  <h4 className="font-bold text-[#164b29] dark:text-[#ecc26a] uppercase tracking-wider text-[11px]">
                    2. Tier Financial Terms &amp; Ledger Totals (Read-Only)
                  </h4>
                  <span className="text-[10px] font-bold text-stone-500 dark:text-emerald-200/80">
                    {(editLoanForm.totalPaid || 0) > 0
                      ? 'Switching Tier updates schedule & preserves Total Paid'
                      : 'Select a Loan Product Tier above to change plan'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Principal (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(editLoanForm.principal || 0).toLocaleString('en-IN')}</span>
                  </div>

                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Interest Due (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(editLoanForm.interestAmount || 0).toLocaleString('en-IN')}</span>
                  </div>

                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Doc Charges (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(editLoanForm.docCharges || 0).toLocaleString('en-IN')}</span>
                  </div>

                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Savings Deposit (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(editLoanForm.savingsAmount || 0).toLocaleString('en-IN')}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-2.5 bg-[#f5faf6] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Total Payable (Locked)</span>
                    <span className="font-mono font-black text-[#164b29] dark:text-[#ecc26a] text-sm">
                      ₹{(Number(editLoanForm.principal || 0) + Number(editLoanForm.interestAmount || 0) + Number(editLoanForm.savingsAmount || 0)).toLocaleString('en-IN')}
                    </span>
                  </div>

                  <div className="p-2.5 bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl">
                    <span className="block text-[10px] font-bold text-emerald-800 dark:text-emerald-300 uppercase">Total Paid So Far (Locked)</span>
                    <span className="font-mono font-black text-emerald-700 dark:text-emerald-400 text-sm">
                      ₹{Number(editLoanForm.totalPaid || 0).toLocaleString('en-IN')}
                    </span>
                  </div>

                  <div className="p-2.5 bg-rose-50/70 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl">
                    <span className="block text-[10px] font-bold text-rose-800 dark:text-rose-300 uppercase">Remaining Balance (Locked)</span>
                    <span className="font-mono font-black text-rose-800 dark:text-rose-400 text-sm">
                      ₹{Number(editLoanForm.outstandingTotal || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>
              </div>

              {/* Section 3: Customer & Family Contact */}
              <div className="space-y-3">
                <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] border-b border-[#dcebe0] pb-1">
                  3. Customer & Nominee Information
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Customer Full Name</label>
                    <input
                      type="text"
                      value={editLoanForm.customerName}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, customerName: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Customer Primary Phone</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      pattern="[0-9]{10}"
                      value={editLoanForm.customerPhone}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, customerPhone: sanitizePhoneInput(e.target.value) })}
                      placeholder="10-digit number"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Husband / Father Name</label>
                    <div className="flex gap-2">
                      <select
                        value={editLoanForm.guardianRelation}
                        onChange={(e) => setEditLoanForm({ ...editLoanForm, guardianRelation: e.target.value })}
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
                        value={editLoanForm.spouseName}
                        onChange={(e) => setEditLoanForm({ ...editLoanForm, spouseName: e.target.value })}
                        placeholder="Spouse / Father Name"
                        className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Nominee Name</label>
                    <input
                      type="text"
                      value={editLoanForm.nomineeName}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, nomineeName: e.target.value })}
                      placeholder="Nominee full name"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Nominee Phone</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      pattern="[0-9]{10}"
                      value={editLoanForm.nomineePhone}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, nomineePhone: sanitizePhoneInput(e.target.value) })}
                      placeholder="10-digit mobile"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Internal Notes & Remarks</label>
                    <input
                      type="text"
                      value={editLoanForm.notes}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, notes: e.target.value })}
                      placeholder="Any account notes..."
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateLoanMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  {updateLoanMutation.isPending ? 'Saving...' : 'Save Loan Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <CustomerLocationModal
        customer={locationModalCustomer}
        onClose={() => setLocationModalCustomer(null)}
      />
    </div>
  );
};
