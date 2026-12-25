import React, { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useDebounce } from '../hooks/useDebounce';
import { useScopedState } from '../hooks/useScopedState';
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
import { 
  ClipboardList, 
  Plus, 
  Search, 
  MapPin, 
  Users, 
  Phone, 
  IndianRupee, 
  Clock, 
  CheckCircle2, 
  XCircle, 
  ArrowRight, 
  ArrowLeft,
  UserCheck,
  CreditCard,
  ShieldCheck,
  User,
  Heart,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Trash2,
  X
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { Enquiry, EnquiryMemberKYC } from '../types';
import { LocationInputField } from '../components/CustomerLocationModal';
import { buildGoogleMapsUrl, formatLocationText, parseLocationInput } from '../utils/location';
import { uiAlert, uiConfirm } from '../utils/uiConfirm';
import { formatShortCustomerId, matchesCustomerIdSearch } from '../utils/loanNumber';

const GlassEnquiryCardSkeleton: React.FC = () => (
  <div className="glass-skeleton rounded-2xl p-5 space-y-4">
    <div className="flex items-start justify-between gap-2 border-b border-[#dcebe0]/70 dark:border-emerald-900/20 pb-3">
      <div className="space-y-2">
        <div className="h-4 w-20 bg-stone-300 dark:bg-stone-700 rounded-md" />
        <div className="h-4 w-32 bg-stone-300 dark:bg-stone-700 rounded-md" />
      </div>
      <div className="h-6 w-24 bg-amber-500/20 rounded-full" />
    </div>
    <div className="space-y-2.5">
      <div className="h-3.5 w-40 bg-stone-200 dark:bg-stone-800 rounded-md" />
      <div className="h-3.5 w-32 bg-stone-200 dark:bg-stone-800 rounded-md" />
      <div className="h-4 w-44 bg-stone-300 dark:bg-stone-700 rounded-md" />
    </div>
    <div className="pt-2 flex items-center justify-between border-t border-[#dcebe0]/70 dark:border-emerald-900/20">
      <div className="h-3 w-24 bg-stone-200 dark:bg-stone-800 rounded" />
      <div className="h-8 w-28 bg-amber-500/20 rounded-xl" />
    </div>
  </div>
);

export const LoanEnquiries: React.FC = () => {
  const { user, isAdmin, isBranchAdmin, isManager } = useAuth();
  const { selectedBranchId } = useBranch();
  const { canCreate, canDelete } = usePagePermission('enquiries');
  const queryClient = useQueryClient();

  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebounce(searchTerm, 300);
  const [statusFilter, setStatusFilter] = useState('PENDING');
  const [pageSize, setPageSize] = useState<number | 'ALL'>(50);
  const [currentPage, setCurrentPage] = useScopedState<number>(
    1,
    `${selectedBranchId}|${statusFilter}|${debouncedSearchTerm}|${String(pageSize)}`
  );
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [reviewModalEnquiry, setReviewModalEnquiry] = useState<Enquiry | null>(null);

  // Multi-Member KYC modal state for the enquiry creator / staff
  const [kycModalEnquiry, setKycModalEnquiry] = useState<Enquiry | null>(null);
  const [kycMembers, setKycMembers] = useState<EnquiryMemberKYC[]>([]);
  const [activeMemberTab, setActiveMemberTab] = useState(0);
  const [kycRemarks, setKycRemarks] = useState('');
  const [kycError, setKycError] = useState('');
  const [memberSuccessMsg, setMemberSuccessMsg] = useState('');
  const [savingMemberIndex, setSavingMemberIndex] = useState<number | null>(null);
  const [expandedEnquiryKycId, setExpandedEnquiryKycId] = useState<string | null>(null);

  // Customer search inside KYC modal for instant member auto-fill
  const [memberSearchTerm, setMemberSearchTerm] = useState('');
  const [isMemberSearchOpen, setIsMemberSearchOpen] = useState(false);

  const isMemberKycComplete = (m: EnquiryMemberKYC) =>
    Boolean(
      m.memberName?.trim() &&
      m.spouseName?.trim() &&
      m.nomineeName?.trim() &&
      (m.location?.lat != null || parseLocationInput(m.locationText || '')) &&
      m.smartCardNumber?.trim() &&
      m.aadharNumber?.trim() &&
      m.voterIdNumber?.trim() &&
      m.panNumber?.trim()
    );

  // Pre-load customer directory for quick KYC auto-fill (scoped to enquiry branch)
  const enquiryBranchId = extractBranchId(kycModalEnquiry?.branchId) || selectedBranchId;
  const { data: customersData } = useQuery({
    queryKey: ['customersList', enquiryBranchId],
    queryFn: () => api.getCustomers({ branchId: enquiryBranchId, limit: 2000 }),
    enabled: !!kycModalEnquiry,
    staleTime: 5 * 60 * 1000
  });
  const allCustomers = React.useMemo(() => customersData?.customers || [], [customersData?.customers]);

  const filteredExistingCustomers = React.useMemo(() => {
    if (!memberSearchTerm.trim()) return [];
    const term = memberSearchTerm.toLowerCase().trim();
    return allCustomers.filter((c: any) =>
      (c.name && c.name.toLowerCase().includes(term)) ||
      matchesCustomerIdSearch(c.customerId, term) ||
      (c.phone && c.phone.includes(term)) ||
      (c.area && c.area.toLowerCase().includes(term)) ||
      (c.aadharNumber && c.aadharNumber.includes(term)) ||
      (c.smartCardNumber && c.smartCardNumber.toLowerCase().includes(term)) ||
      (c.voterIdNumber && c.voterIdNumber.toLowerCase().includes(term)) ||
      (c.panNumber && c.panNumber.toLowerCase().includes(term))
    ).slice(0, 10);
  }, [allCustomers, memberSearchTerm]);

  // New enquiry form state
  const [formData, setFormData] = useState({
    place: '',
    membersCount: 5,
    name: '',
    phone: '',
    amount: 20000,
    remarks: ''
  });

  // Review form state
  const [reviewData, setReviewData] = useState<{
    status: 'APPROVED' | 'REJECTED';
    managerRemarks: string;
  }>({
    status: 'APPROVED',
    managerRemarks: ''
  });

  // Fetch enquiries with server-side pagination
  const isAllPageSize = pageSize === 'ALL';
  const { data, isLoading } = useQuery({
    queryKey: ['enquiries', selectedBranchId, statusFilter, debouncedSearchTerm, isAllPageSize ? 1 : currentPage, isAllPageSize ? 'ALL' : pageSize],
    queryFn: () => api.getEnquiries({
      branchId: selectedBranchId,
      status: statusFilter,
      search: debouncedSearchTerm,
      page: isAllPageSize ? 1 : currentPage,
      limit: isAllPageSize ? 10000 : pageSize
    }),
    placeholderData: (prev) => prev,
    staleTime: 5 * 60 * 1000
  });

  const enquiries: Enquiry[] = useMemo(() => data?.enquiries || [], [data?.enquiries]);
  const totalCount = Number(data?.pagination?.total ?? enquiries.length);
  const effectiveSize = typeof pageSize === 'number' ? pageSize : 50;
  const totalPages = isAllPageSize ? 1 : Math.max(1, Number(data?.pagination?.pages ?? Math.ceil(totalCount / effectiveSize)));
  const startIndex = isAllPageSize ? 0 : (currentPage - 1) * effectiveSize;
  const endIndex = isAllPageSize ? totalCount : Math.min(startIndex + enquiries.length, totalCount);

  const pagedEnquiries = enquiries;

  // Create mutation
  const createMutation = useMutation({
    mutationFn: (payload: any) => api.createEnquiry(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['enquiries'] });
      setIsCreateModalOpen(false);
      setFormData({
        place: '',
        membersCount: 5,
        name: '',
        phone: '',
        amount: 20000,
        remarks: ''
      });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to create enquiry');
    }
  });

  // Review mutation
  const reviewMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: any }) => api.reviewEnquiry(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['enquiries'] });
      setReviewModalEnquiry(null);
      setReviewData({ status: 'APPROVED', managerRemarks: '' });
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to save review');
    }
  });

  // Save an individual member during field visit
  const saveMemberMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: any }) => api.submitEnquiryMemberKyc(id, payload),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['enquiries'] });
      setKycError('');
      setSavingMemberIndex(null);

      if (data.enquiry) {
        setKycModalEnquiry(data.enquiry);
        if (data.enquiry.kyc?.members) {
          setKycMembers(prev => {
            const count = Math.max(data.enquiry.membersCount || 1, prev.length);
            const merged: EnquiryMemberKYC[] = [];
            for (let i = 0; i < count; i++) {
              const existingSaved = data.enquiry.kyc.members.find((sm: any) => sm.memberIndex === i + 1);
              if (existingSaved) {
                merged.push({ ...existingSaved, locationText: formatLocationText(existingSaved.location) });
              } else if (prev[i]) {
                merged.push({ ...prev[i], memberIndex: i + 1 });
              } else {
                merged.push({
                  memberIndex: i + 1,
                  memberName: '',
                  guardianRelation: 'W/O',
                  spouseName: '',
                  nomineeName: '',
                  nomineeRelationship: 'Spouse',
                  phone: '',
                  location: null,
                  locationText: '',
                  smartCardNumber: '',
                  aadharNumber: '',
                  voterIdNumber: '',
                  panNumber: ''
                });
              }
            }
            return merged;
          });
        }
      }

      if (data.isAllCompleted) {
        setMemberSuccessMsg(`✓ All ${data.targetCount} members verified! Group KYC completed.`);
      } else {
        setMemberSuccessMsg(data.message || `✓ Member #${data.savedMemberIndex} verified and saved!`);
        const nextPendingIdx = kycMembers.findIndex((m, idx) =>
          idx !== activeMemberTab && !isMemberKycComplete(m)
        );
        if (nextPendingIdx !== -1) {
          setActiveMemberTab(nextPendingIdx);
        } else if (activeMemberTab < kycMembers.length - 1) {
          setActiveMemberTab(activeMemberTab + 1);
        }
      }
    },
    onError: (err: any) => {
      setSavingMemberIndex(null);
      setKycError(err.message || 'Failed to save member KYC');
    }
  });

  // Bulk KYC submission mutation for logger/creator staff
  const submitKycMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: any }) => api.submitEnquiryKyc(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['enquiries'] });
      setKycModalEnquiry(null);
      setKycMembers([]);
      setKycRemarks('');
      setKycError('');
      setMemberSuccessMsg('');
    },
    onError: (err: any) => {
      setKycError(err.message || 'Failed to submit group KYC details');
    }
  });

  // Delete a member from group KYC
  const deleteMemberMutation = useMutation({
    mutationFn: ({ enquiryId, memberIndex }: { enquiryId: string; memberIndex: number }) =>
      api.deleteEnquiryMember(enquiryId, memberIndex),
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ['enquiries'] });
      if (data.enquiry) {
        setKycModalEnquiry(data.enquiry);
      }
      if (data.isAllCompleted) {
        setMemberSuccessMsg(`✓ Member removed. All remaining ${data.remainingCount} members are verified! Group KYC completed.`);
      } else {
        setMemberSuccessMsg(data.message || `Member removed. Group now has ${data.remainingCount} member(s).`);
      }
    },
    onError: (err: any) => {
      setKycError(err.message || 'Failed to remove member from group');
    }
  });

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.place.trim() || !formData.name.trim()) {
      uiAlert('Place and Customer Name are required.');
      return;
    }
    if (!Number.isFinite(Number(formData.amount)) || Number(formData.amount) <= 0) {
      uiAlert('Requested Loan Amount must be greater than zero.');
      return;
    }
    if (!Number.isFinite(Number(formData.membersCount)) || Number(formData.membersCount) < 1) {
      uiAlert('Members count must be at least 1.');
      return;
    }
    const phErr = validateOptionalPhone10(formData.phone, 'Contact Phone Number');
    if (phErr) {
      uiAlert(phErr);
      return;
    }
    createMutation.mutate({
      ...formData,
      place: formData.place.trim(),
      name: formData.name.trim()
    });
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewModalEnquiry || !reviewData.managerRemarks) return;
    const isApprove = reviewData.status === 'APPROVED';
    const ok = await uiConfirm({
      title: isApprove ? 'Approve Loan Enquiry?' : 'Reject Loan Enquiry?',
      subtitle: `${reviewModalEnquiry.name} • ${reviewModalEnquiry.place}`,
      message: `Are you sure you want to mark this ₹${Number(reviewModalEnquiry.amount || 0).toLocaleString('en-IN')} loan enquiry (${reviewModalEnquiry.membersCount} members) as ${reviewData.status}?`,
      details: `Remarks: ${reviewData.managerRemarks}`,
      tone: isApprove ? 'info' : 'danger',
      confirmLabel: isApprove ? 'Yes, Approve Enquiry' : 'Yes, Reject Enquiry'
    });
    if (!ok) return;
    reviewMutation.mutate({
      id: reviewModalEnquiry._id,
      payload: reviewData
    });
  };

  // Open KYC Modal initialized with all members from enquiry.membersCount
  const handleOpenKycModal = (enquiry: Enquiry) => {
    setKycModalEnquiry(enquiry);
    setKycError('');
    setMemberSuccessMsg('');
    setSavingMemberIndex(null);
    setKycRemarks(enquiry.kyc?.remarks || '');

    const targetCount = Math.max(enquiry.membersCount || 1, 1);
    const initial: EnquiryMemberKYC[] = [];
    const existingMembers = enquiry.kyc?.members || [];

    for (let i = 0; i < Math.max(targetCount, existingMembers.length); i++) {
      const saved = existingMembers.find(m => m.memberIndex === i + 1);
      if (saved) {
        initial.push({
          ...saved,
          guardianRelation: saved.guardianRelation || 'W/O',
          locationText: formatLocationText(saved.location),
          memberIndex: i + 1
        });
      } else {
        initial.push({
          memberIndex: i + 1,
          memberName: i === 0 ? enquiry.name : '',
          guardianRelation: 'W/O',
          spouseName: '',
          nomineeName: '',
          nomineeRelationship: 'Spouse',
          phone: i === 0 ? (enquiry.phone || '') : '',
          location: null,
          locationText: '',
          smartCardNumber: i === 0 ? (enquiry.kyc?.smartCardNumber || '') : '',
          aadharNumber: i === 0 ? (enquiry.kyc?.aadharNumber || '') : '',
          voterIdNumber: i === 0 ? (enquiry.kyc?.voterIdNumber || '') : '',
          panNumber: i === 0 ? (enquiry.kyc?.panNumber || '') : ''
        });
      }
    }
    setKycMembers(initial);

    // Pick first unverified member tab (all 7 mandatory fields), or 0
    const firstUnsaved = initial.findIndex(m => !(m.memberName && m.spouseName && m.nomineeName && (m.location?.lat != null || parseLocationInput(m.locationText || '')) && m.smartCardNumber && m.aadharNumber && m.voterIdNumber && m.panNumber));
    setActiveMemberTab(firstUnsaved >= 0 ? firstUnsaved : 0);
  };

  const handleSaveCurrentMember = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!kycModalEnquiry) return;
    const cur = kycMembers[activeMemberTab];
    if (!cur) return;

    if (!cur.memberName || !cur.memberName.trim()) {
      setKycError(`Member #${activeMemberTab + 1}: Member Full Name is required.`);
      return;
    }
    if (!cur.spouseName || !cur.spouseName.trim()) {
      setKycError(`Member #${activeMemberTab + 1} (${cur.memberName}): Spouse / Husband / Father Name is required.`);
      return;
    }
    if (!cur.nomineeName || !cur.nomineeName.trim()) {
      setKycError(`Member #${activeMemberTab + 1} (${cur.memberName}): Nominee Name is required.`);
      return;
    }
    const scErr = validateSmartCard12(cur.smartCardNumber, { required: true, fieldLabel: `Member #${activeMemberTab + 1} (${cur.memberName}): Smart Card Number` });
    if (scErr) {
      setKycError(scErr);
      return;
    }
    const aadharErr = validateAadhaar12(cur.aadharNumber, { required: true, fieldLabel: `Member #${activeMemberTab + 1} (${cur.memberName}): Aadhaar Number` });
    if (aadharErr) {
      setKycError(aadharErr);
      return;
    }
    const voterErr = validateVoterId(cur.voterIdNumber, {
      required: true,
      fieldLabel: `Member #${activeMemberTab + 1} (${cur.memberName}): Voter ID Number`
    });
    if (voterErr) {
      setKycError(voterErr);
      return;
    }
    const panErr = validatePan10(cur.panNumber, { required: true, fieldLabel: `Member #${activeMemberTab + 1} (${cur.memberName}): PAN Card Number` });
    if (panErr) {
      setKycError(panErr);
      return;
    }
    const memPhErr = validateOptionalPhone10(cur.phone, `Member #${activeMemberTab + 1} Contact Phone`);
    if (memPhErr) {
      setKycError(memPhErr);
      return;
    }
    const parsedMemLoc = cur.location?.lat != null && !cur.locationText
      ? { lat: cur.location.lat, lng: cur.location.lng }
      : parseLocationInput(cur.locationText ?? formatLocationText(cur.location));
    if (!parsedMemLoc) {
      setKycError(`Member #${activeMemberTab + 1} (${cur.memberName}): Location is required before saving KYC (click Add Location or enter valid coordinates).`);
      return;
    }

    setKycError('');
    setMemberSuccessMsg('');
    const targetIdx = cur.memberIndex || (activeMemberTab + 1);
    setSavingMemberIndex(targetIdx);

    const { locationText: _omitText, ...restCur } = cur;
    saveMemberMutation.mutate({
      id: kycModalEnquiry._id,
      payload: {
        ...restCur,
        location: parsedMemLoc,
        memberIndex: targetIdx,
        totalGroupMembers: kycMembers.length,
        remarks: kycRemarks
      }
    });
  };

  const updateCurrentMember = (field: keyof EnquiryMemberKYC, value: any) => {
    setKycMembers(prev => {
      const copy = [...prev];
      if (copy[activeMemberTab]) {
        copy[activeMemberTab] = {
          ...copy[activeMemberTab],
          [field]: value
        };
      }
      return copy;
    });
  };

  const handleAddMember = () => {
    setKycMembers(prev => [
      ...prev,
      {
        memberIndex: prev.length + 1,
        memberName: '',
        guardianRelation: 'W/O',
        spouseName: '',
        nomineeName: '',
        nomineeRelationship: 'Spouse',
        phone: '',
        location: null,
        locationText: '',
        smartCardNumber: '',
        aadharNumber: '',
        voterIdNumber: '',
        panNumber: ''
      }
    ]);
    setActiveMemberTab(kycMembers.length);
  };

  const handleRemoveMember = async (idxToRemove: number) => {
    if (kycMembers.length <= 1) {
      uiAlert('A loan group must have at least 1 member.');
      return;
    }
    const memberToRemove = kycMembers[idxToRemove];
    const memberIndexNumber = memberToRemove?.memberIndex || (idxToRemove + 1);
    const memberLabel = memberToRemove?.memberName?.trim() || `Member #${memberIndexNumber}`;

    const ok = await uiConfirm({
      title: 'Remove Enquiry Member?',
      subtitle: `${kycModalEnquiry?.name || 'Loan Enquiry'} • Member #${memberIndexNumber}`,
      message: `Are you sure you want to remove ${memberLabel} from this enquiry's KYC list?`,
      details: 'This immediately removes the member KYC record from the database.',
      tone: 'danger',
      confirmLabel: 'Yes, Remove Member'
    });
    if (!ok) return;

    const filtered = kycMembers.filter((_, idx) => idx !== idxToRemove);
    const updated = filtered.map((m, idx) => ({ ...m, memberIndex: idx + 1 }));
    setKycMembers(updated);
    if (activeMemberTab >= updated.length) {
      setActiveMemberTab(Math.max(0, updated.length - 1));
    }

    if (kycModalEnquiry) {
      deleteMemberMutation.mutate({
        enquiryId: kycModalEnquiry._id,
        memberIndex: memberIndexNumber
      });
    }
  };

  const handleKycSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!kycModalEnquiry) return;

    const payloadMembers: any[] = [];
    for (let i = 0; i < kycMembers.length; i++) {
      const m = kycMembers[i];
      if (!m.memberName || !m.memberName.trim()) {
        setKycError(`Member #${i + 1}: Member Full Name is required.`);
        setActiveMemberTab(i);
        return;
      }
      if (!m.spouseName || !m.spouseName.trim()) {
        setKycError(`Member #${i + 1} (${m.memberName}): Spouse / Husband / Father Name is required.`);
        setActiveMemberTab(i);
        return;
      }
      if (!m.nomineeName || !m.nomineeName.trim()) {
        setKycError(`Member #${i + 1} (${m.memberName}): Nominee Name is required.`);
        setActiveMemberTab(i);
        return;
      }
      const mLoc = parseLocationInput(m.locationText ?? formatLocationText(m.location));
      if (!mLoc) {
        setKycError(`Member #${i + 1} (${m.memberName}): Location is required before saving KYC (click Add Location or enter valid coordinates).`);
        setActiveMemberTab(i);
        return;
      }
      const scErr = validateSmartCard12(m.smartCardNumber, { required: true, fieldLabel: `Member #${i + 1} (${m.memberName}): Smart Card Number` });
      if (scErr) {
        setKycError(scErr);
        setActiveMemberTab(i);
        return;
      }
      const aadharErr = validateAadhaar12(m.aadharNumber, { required: true, fieldLabel: `Member #${i + 1} (${m.memberName}): Aadhaar Number` });
      if (aadharErr) {
        setKycError(aadharErr);
        setActiveMemberTab(i);
        return;
      }
      const voterErr = validateVoterId(m.voterIdNumber, {
        required: true,
        fieldLabel: `Member #${i + 1} (${m.memberName}): Voter ID Number`
      });
      if (voterErr) {
        setKycError(voterErr);
        setActiveMemberTab(i);
        return;
      }
      const panErr = validatePan10(m.panNumber, { required: true, fieldLabel: `Member #${i + 1} (${m.memberName}): PAN Card Number` });
      if (panErr) {
        setKycError(panErr);
        setActiveMemberTab(i);
        return;
      }
      const { locationText: _omitText, ...restM } = m;
      payloadMembers.push({ ...restM, location: mLoc });
    }

    submitKycMutation.mutate({
      id: kycModalEnquiry._id,
      payload: {
        members: payloadMembers,
        remarks: kycRemarks
      }
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">Loan Enquiries & Field Leads</h2>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            Field staff register prospective customer enquiries. Branch managers visit the location to inspect and approve/reject with remarks.
          </p>
        </div>

        {canCreate && (
          <button
            onClick={() => setIsCreateModalOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>New Loan Enquiry</span>
          </button>
        )}
      </div>

      {/* Filter Tabs & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {[
            { id: 'PENDING', label: 'Pending Visit' },
            { id: 'APPROVED', label: 'Visit Approved' },
            { id: 'KYC_SUBMITTED', label: 'KYC Submitted' },
            { id: 'REJECTED', label: 'Rejected' },
            { id: 'ALL', label: 'All Enquiries' }
          ].map((st) => (
            <button
              key={st.id}
              onClick={() => setStatusFilter(st.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                statusFilter === st.id
                  ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                  : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
              }`}
            >
              {st.label}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          {/* Page Size Selector (matching Customers.tsx) */}
          <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
            <span className="text-[11px] text-stone-500 font-bold uppercase tracking-wider">Per Page:</span>
            {([50, 100, 200, 'ALL'] as (number | 'ALL')[]).map((size) => (
              <button
                key={size}
                type="button"
                onClick={() => { setPageSize(size); setCurrentPage(1); }}
                className={`px-2.5 py-1 text-xs font-bold rounded-lg transition cursor-pointer ${
                  pageSize === size
                    ? 'bg-[#1f6337] text-white shadow-xs'
                    : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-stone-100'
                }`}
              >
                {size === 'ALL' ? `All (${totalCount})` : size}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-stone-400" />
            <input
              type="text"
              placeholder="Search by name, place, phone, enquiry #..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-white border border-[#cde0d3] rounded-xl pl-9 pr-3 py-2 text-xs text-stone-800 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 shadow-xs"
            />
          </div>
        </div>
      </div>

      {/* Enquiries Grid / Table */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((idx) => (
            <GlassEnquiryCardSkeleton key={idx} />
          ))}
        </div>
      ) : enquiries.length === 0 ? (
        <div className="bg-[#ffffff] border border-[#cde0d3] rounded-2xl p-12 text-center shadow-xs">
          <ClipboardList className="w-12 h-12 text-stone-300 mx-auto mb-3" />
          <h3 className="text-stone-800 font-bold text-sm">No Loan Enquiries Found</h3>
          <p className="text-xs text-stone-500 mt-1 max-w-sm mx-auto font-medium">
            {statusFilter !== 'ALL' 
              ? `No enquiries matching status "${statusFilter}".` 
              : 'Collection staff can record a new loan enquiry using the button above.'}
          </p>
          {canCreate && (
            <button
              onClick={() => setIsCreateModalOpen(true)}
              className="mt-4 px-4 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white hover:from-emerald-600 hover:to-[#1f6337] transition cursor-pointer shadow-xs"
            >
              Create New Loan Enquiry
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {pagedEnquiries.map((enquiry) => (
            <div
              key={enquiry._id}
              className="glass-card rounded-2xl p-5 flex flex-col justify-between group"
            >
              <div>
                {/* Card Header */}
                <div className="flex items-start justify-between gap-2 border-b border-[#dcebe0] pb-3">
                  <div>
                    <span className="text-[10px] font-mono font-bold text-[#ecc26a] dark:!text-[#ecc26a] uppercase tracking-wider bg-[#163322] px-2 py-0.5 rounded border border-emerald-800/60 shadow-xs">
                      {enquiry.enquiryNo}
                    </span>
                    <h3 className="text-sm font-bold text-stone-900 mt-1.5">{enquiry.name}</h3>
                  </div>

                  {(() => {
                    const verifiedCount = enquiry.kyc?.members?.filter(isMemberKycComplete)?.length || 0;
                    const totalTarget = enquiry.membersCount || 1;

                    if (enquiry.status === 'KYC_SUBMITTED') {
                      return (
                        <span className="text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider border bg-emerald-100 text-emerald-800 border-emerald-300 flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3 text-emerald-700" />
                          <span className="text-emerald-800 dark:!text-emerald-300">KYC Verified ✓</span>
                        </span>
                      );
                    }

                    if (enquiry.status === 'APPROVED') {
                      if (verifiedCount > 0 && verifiedCount < totalTarget) {
                        return (
                          <span className="text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider border bg-amber-100 text-amber-900 border-amber-300 flex items-center gap-1">
                            <Clock className="w-3 h-3 text-amber-700" />
                            <span className="text-amber-900 dark:!text-amber-300">KYC In Progress ({verifiedCount}/{totalTarget})</span>
                          </span>
                        );
                      }
                      return (
                        <span className="text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider border bg-blue-100 text-blue-800 border-blue-300">
                          Visit Approved
                        </span>
                      );
                    }

                    if (enquiry.status === 'REJECTED') {
                      return (
                        <span className="text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider border bg-rose-100 text-rose-800 border-rose-300">
                          Rejected
                        </span>
                      );
                    }

                    return (
                      <span className="text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider border bg-amber-50 text-amber-800 border-amber-200">
                        Pending Visit
                      </span>
                    );
                  })()}
                </div>

                {/* Details */}
                <div className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center gap-2 text-stone-700">
                    <MapPin className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span className="font-semibold text-stone-800">{enquiry.place}</span>
                  </div>

                  <div className="flex items-center gap-2 text-stone-700">
                    <Users className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>Members Count: <strong className="text-stone-900">{enquiry.membersCount}</strong></span>
                  </div>

                  <div className="flex items-center gap-2 text-stone-700">
                    <IndianRupee className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>Requested Amount: <strong className="text-stone-900 font-bold text-sm">₹{enquiry.amount.toLocaleString('en-IN')}</strong></span>
                  </div>

                  {enquiry.phone && (
                    <div className="flex items-center gap-2 pt-0.5">
                      <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <div className="flex flex-wrap items-center gap-1.5">
                        {enquiry.phone.split(/[/,]/).map((num: string, idx: number) => {
                          const cleanNum = num.trim();
                          if (!cleanNum) return null;
                          return (
                            <a
                              key={idx}
                              href={`tel:${cleanNum.replace(/[^0-9+]/g, '')}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#edf5ef] hover:bg-emerald-50 text-stone-800 hover:text-emerald-700 font-bold rounded-lg border border-[#cde0d3] hover:border-emerald-300 text-xs transition cursor-pointer"
                              title={`Click to call ${enquiry.name} (${cleanNum})`}
                            >
                              <span>{cleanNum}</span>
                            </a>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {enquiry.remarks && (
                    <div className="p-2.5 rounded-xl bg-[#edf5ef] border border-[#cde0d3] text-[11px] text-stone-700 italic">
                      "{enquiry.remarks}"
                    </div>
                  )}

                  <div className="pt-2 text-[10px] text-stone-500 flex items-center justify-between border-t border-[#dcebe0]">
                    <span>Logged by: <strong className="text-stone-700">{enquiry.staffName}</strong></span>
                    <span>{new Date(enquiry.createdAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>
                  </div>

                  {/* Manager Review Box */}
                  {enquiry.managerRemarks && (
                    <div className="mt-2.5 p-2.5 rounded-xl bg-amber-50/80 border border-amber-200 text-xs">
                      <div className="flex items-center justify-between text-[10px] font-bold text-amber-900 mb-1">
                        <span>Manager Visit Decision ({enquiry.reviewedByName || 'Manager'}):</span>
                        {enquiry.reviewedAt && (
                          <span className="text-stone-500 font-normal">{new Date(enquiry.reviewedAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>
                        )}
                      </div>
                      <p className="text-[11px] text-stone-800 leading-relaxed font-medium">{enquiry.managerRemarks}</p>
                    </div>
                  )}

                  {/* Customer KYC Card (Submitted by Logger / Staff) */}
                  {(enquiry.kyc?.smartCardNumber || (enquiry.kyc?.members && enquiry.kyc.members.length > 0)) && (
                    <div className="mt-2.5 p-3 rounded-xl bg-[#f5f8f5] border border-emerald-200 text-xs">
                      <div className="flex items-center justify-between text-[10px] font-bold text-emerald-900 mb-1.5">
                        <span className="flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                          <span>Field KYC Progress ({enquiry.kyc.submittedByName || 'Staff'}):</span>
                        </span>
                        {(() => {
                          const verifiedCount = enquiry.kyc.members?.filter(isMemberKycComplete).length || 0;
                          const totalTarget = enquiry.membersCount || 1;
                          const isFullyVerified = enquiry.status === 'KYC_SUBMITTED' || verifiedCount >= totalTarget;

                          return (
                            <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full border ${
                              isFullyVerified
                                ? 'text-emerald-800 bg-emerald-100 border-emerald-300'
                                : 'text-amber-800 bg-amber-100 border-amber-300'
                            }`}>
                              {verifiedCount} of {totalTarget} Members Verified {isFullyVerified ? '✓' : `(${totalTarget - verifiedCount} Pending)`}
                            </span>
                          );
                        })()}
                      </div>

                      {/* Members Display */}
                      {(() => {
                        const members = (enquiry.kyc.members && enquiry.kyc.members.length > 0)
                          ? enquiry.kyc.members
                          : [
                              {
                                memberIndex: 1,
                                memberName: enquiry.name,
                                spouseName: '',
                                nomineeName: '',
                                nomineeRelationship: 'Spouse',
                                smartCardNumber: enquiry.kyc.smartCardNumber,
                                aadharNumber: enquiry.kyc.aadharNumber,
                                voterIdNumber: enquiry.kyc.voterIdNumber,
                                panNumber: enquiry.kyc.panNumber
                              }
                            ];
                        const isExpanded = expandedEnquiryKycId === enquiry._id;

                        return (
                          <div className="space-y-2 mt-2">
                            {/* Toggle button if more than 1 member */}
                            {members.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setExpandedEnquiryKycId(isExpanded ? null : enquiry._id)}
                                className="text-[11px] font-bold text-amber-800 hover:text-[#164b29] flex items-center gap-1 cursor-pointer my-1"
                              >
                                <span>{isExpanded ? 'Hide Member List' : `View All ${members.length} Members KYC Details`}</span>
                                {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                              </button>
                            )}

                            {/* Render members (either first only or all if expanded or 1) */}
                            {(isExpanded ? members : members.slice(0, 1)).map((m: any, mIdx: number) => (
                              <div key={mIdx} className="bg-white p-2.5 rounded-lg border border-stone-200 space-y-1.5 shadow-xs">
                                <div className="flex items-center justify-between border-b border-stone-100 pb-1 text-[11px] gap-2">
                                  <span className="font-bold text-stone-900 inline-flex items-center gap-1.5 flex-wrap">
                                    <span>#{m.memberIndex || mIdx + 1}. {m.memberName}</span>
                                    {m.location?.lat != null && m.location?.lng != null && (
                                      <a
                                        href={buildGoogleMapsUrl(m.location)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center justify-center p-0.5 rounded bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 transition"
                                        title={`Open Member Location (${Number(m.location.lat).toFixed(5)}, ${Number(m.location.lng).toFixed(5)})`}
                                      >
                                        <MapPin className="w-3 h-3" />
                                      </a>
                                    )}
                                  </span>
                                  {m.spouseName && (
                                    <span className="text-[10px] text-stone-500">
                                      {[m.guardianRelation, m.spouseName].filter(Boolean).join(' ') || m.spouseName}
                                    </span>
                                  )}
                                </div>
                                {m.nomineeName && (
                                  <div className="text-[10px] text-stone-600">
                                    Nominee: <strong className="text-stone-800">{m.nomineeName}</strong> ({m.nomineeRelationship || 'Spouse'})
                                  </div>
                                )}
                                {m.phone && m.phone !== '-' && (
                                  <div className="text-[10px] text-stone-600 flex items-center gap-1">
                                    <span>Phone:</span>
                                    <a
                                      href={`tel:${m.phone.replace(/[^0-9+]/g, '')}`}
                                      className="inline-flex items-center gap-1 font-bold text-emerald-700 hover:text-emerald-900"
                                      title={`Click to call ${m.memberName} (${m.phone})`}
                                    >
                                      <Phone className="w-2.5 h-2.5 text-emerald-600" />
                                      <span>{m.phone}</span>
                                    </a>
                                  </div>
                                )}
                                <div className="grid grid-cols-2 gap-1 text-[10px] text-stone-600 font-mono">
                                  <div>Smart Card: <strong className="text-stone-900">{m.smartCardNumber || '—'}</strong></div>
                                  <div>Aadhaar: <strong className="text-stone-900">{m.aadharNumber || '—'}</strong></div>
                                  <div>Voter ID: <strong className="text-stone-900">{m.voterIdNumber || '—'}</strong></div>
                                  <div>PAN: <strong className="text-stone-900">{m.panNumber || '—'}</strong></div>
                                </div>
                              </div>
                            ))}

                            {enquiry.kyc.remarks && (
                              <p className="text-[10px] text-stone-500 italic mt-1 font-sans">"{enquiry.kyc.remarks}"</p>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-4 pt-3 border-t border-[#dcebe0] flex flex-col gap-2">
                {(() => {
                  const currentUserId = user?._id || user?.id;
                  const creatorId = (enquiry.staffId as any)?._id || (enquiry.staffId as any)?.id || enquiry.staffId;
                  const isLogger = String(creatorId) === String(currentUserId);
                  const cardCaps = getPageCapabilities(user, 'enquiries', extractBranchId(enquiry.branchId) || selectedBranchId);
                  const canReviewVisit = cardCaps.canEdit && (isAdmin || isBranchAdmin || isManager);
                  const canEditKyc = cardCaps.canEdit && (isLogger || isAdmin || isBranchAdmin || isManager);

                  return (
                    <>
                      {/* 1. Manager records site visit decision when PENDING */}
                      {canReviewVisit && enquiry.status === 'PENDING' && (
                        <button
                          onClick={() => {
                            setReviewModalEnquiry(enquiry);
                            setReviewData({ status: 'APPROVED', managerRemarks: '' });
                          }}
                          className="w-full py-2.5 rounded-xl text-xs font-bold bg-[#edf5ef] text-[#164b29] border border-[#cde0d3] hover:bg-[#dcebe0] transition flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                        >
                          <UserCheck className="w-3.5 h-3.5 text-amber-800" />
                          <span>Record Visit Decision (Approve / Reject)</span>
                        </button>
                      )}

                      {/* Staff waiting for visit */}
                      {!canReviewVisit && enquiry.status === 'PENDING' && (
                        <div className="p-2 rounded-xl bg-amber-50 border border-amber-200 text-center">
                          <span className="text-[11px] text-amber-800 italic flex items-center justify-center gap-1.5 font-medium">
                            <Clock className="w-3.5 h-3.5 text-amber-700" />
                            <span>Awaiting Manager Site Visit Decision</span>
                          </span>
                        </div>
                      )}

                      {/* 2. After visit is APPROVED, logger creator enters KYC details (individual field visits) */}
                      {enquiry.status === 'APPROVED' && canEditKyc && (() => {
                        const verifiedCount = enquiry.kyc?.members?.filter(isMemberKycComplete).length || 0;
                        const totalTarget = enquiry.membersCount || 1;
                        const remaining = Math.max(0, totalTarget - verifiedCount);

                        return (
                          <button
                            onClick={() => handleOpenKycModal(enquiry)}
                            className="w-full py-2.5 rounded-xl text-xs font-black bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white hover:from-emerald-600 hover:to-[#1f6337] shadow-md shadow-emerald-950/20 transition flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <CreditCard className="w-4 h-4 text-white" />
                            {verifiedCount === 0 ? (
                              <span>Start Field Visit KYC ({totalTarget} Members)</span>
                            ) : (
                              <span>Continue Field Visit KYC ({verifiedCount}/{totalTarget} Saved, {remaining} Pending)</span>
                            )}
                          </button>
                        );
                      })()}

                      {/* If approved, but current staff is not permitted to edit KYC */}
                      {enquiry.status === 'APPROVED' && !canEditKyc && (
                        <div className="p-2 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
                          <span className="text-[11px] text-emerald-800 font-bold flex items-center justify-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Visit Approved! KYC in progress by {enquiry.staffName}</span>
                          </span>
                        </div>
                      )}

                      {/* Once KYC is submitted: Show verified completion status */}
                      {enquiry.status === 'KYC_SUBMITTED' && (
                        <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-center">
                          <span className="text-xs text-emerald-800 font-bold flex items-center justify-center gap-1.5">
                            <ShieldCheck className="w-4 h-4 text-emerald-600" />
                            <span>Group KYC Verified & Completed ({enquiry.kyc?.members?.length || enquiry.membersCount} Members) ✓</span>
                          </span>
                        </div>
                      )}

                      {/* Edit/update KYC option if logger or manager needs to make edits */}
                      {enquiry.status === 'KYC_SUBMITTED' && canEditKyc && !enquiry.convertedToLoanId && (
                        <button
                          onClick={() => handleOpenKycModal(enquiry)}
                          className="w-full py-1.5 rounded-lg text-[11px] font-bold text-stone-700 hover:text-stone-900 bg-[#edf5ef] hover:bg-[#dcebe0] border border-[#cde0d3] transition flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <CreditCard className="w-3 h-3 text-stone-600" />
                          <span>Update / Edit Verified KYC Details ({enquiry.kyc?.members?.length || enquiry.membersCount} Members)</span>
                        </button>
                      )}

                      {enquiry.convertedToLoanId && (
                        <div className="p-2 rounded-xl bg-sky-50 border border-sky-200 text-center">
                          <span className="text-[11px] text-sky-800 font-bold flex items-center justify-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-sky-600" />
                            <span>Converted to Formal Loan ✓</span>
                          </span>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pagination Toolbar (matching Customers.tsx) */}
      {!isLoading && enquiries.length > 0 && (
        <div className="px-4 py-3 bg-[#f2f8f4] border border-[#cde0d3] rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-3 text-xs shadow-xs">
          <div className="text-stone-600 font-medium">
            Showing{' '}
            <span className="font-bold text-stone-900">
              {totalCount === 0 ? 0 : startIndex + 1}
            </span>
            {' '}–{' '}
            <span className="font-bold text-stone-900">
              {endIndex}
            </span>
            {' '}of{' '}
            <span className="font-bold text-amber-900">{totalCount}</span> Loan Enquiries
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCurrentPage(1)}
              disabled={currentPage <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="First Page"
            >
              <ChevronsLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
              disabled={currentPage <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Previous Page"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-900 text-xs">
              Page {currentPage} of {Math.max(1, totalPages)}
            </div>

            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
              disabled={currentPage >= totalPages}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Next Page"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setCurrentPage(totalPages)}
              disabled={currentPage >= totalPages}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Last Page"
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* CREATE LOAN ENQUIRY MODAL */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] border border-[#cde0d3] rounded-2xl w-full max-w-md p-6 shadow-2xl relative my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <ClipboardList className="w-5 h-5 text-amber-700" />
                  <span>New Loan Enquiry Form</span>
                </h2>
                <p className="text-xs text-stone-500 mt-1 font-medium">
                  Field lead inquiry. Fill the location and prospect details for manager visit.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateModalOpen(false)}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Place / Area / Village <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Punjai Puliyampatti, Town Center..."
                  value={formData.place}
                  onChange={(e) => setFormData({ ...formData, place: e.target.value })}
                  className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-medium"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Members Count <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    required
                    value={formData.membersCount || ''}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      setFormData({ ...formData, membersCount: Number.isNaN(v) ? 0 : v });
                    }}
                    onBlur={() => setFormData(prev => ({ ...prev, membersCount: Math.min(50, Math.max(1, prev.membersCount || 1)) }))}
                    className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 focus:outline-hidden focus:border-emerald-600 font-medium"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Requested Amount (₹) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    required
                    value={formData.amount || ''}
                    onChange={(e) => setFormData({ ...formData, amount: parseFloat(e.target.value) || 0 })}
                    className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 focus:outline-hidden focus:border-emerald-600 font-medium font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Contact / Customer Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="Enter applicant full name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-medium"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Contact Phone Number
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  pattern="[0-9]{10}"
                  placeholder="10-digit mobile number"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: sanitizePhoneInput(e.target.value) })}
                  className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Staff Notes / Remarks
                </label>
                <textarea
                  rows={2}
                  placeholder="Field notes about the group or requirement..."
                  value={formData.remarks}
                  onChange={(e) => setFormData({ ...formData, remarks: e.target.value })}
                  className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#dcebe0]">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-stone-600 hover:text-stone-900 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createMutation.isPending}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white hover:from-emerald-600 hover:to-[#1f6337] shadow-sm transition cursor-pointer disabled:opacity-50"
                >
                  {createMutation.isPending ? 'Submitting...' : 'Submit Loan Enquiry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MANAGER VISIT DECISION MODAL */}
      {reviewModalEnquiry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] border border-[#cde0d3] rounded-2xl w-full max-w-md p-6 shadow-2xl relative my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <UserCheck className="w-5 h-5 text-amber-700" />
                  <span>Record Manager Visit Decision</span>
                </h2>
                <p className="text-xs text-stone-500 mt-1 font-medium">
                  Reviewing enquiry <strong className="text-stone-800">{reviewModalEnquiry.enquiryNo}</strong> for <strong className="text-stone-800">{reviewModalEnquiry.name}</strong> ({reviewModalEnquiry.place}).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewModalEnquiry(null)}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleReviewSubmit} className="mt-4 space-y-4">
              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-2">
                  Visit Decision Status <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setReviewData({ ...reviewData, status: 'APPROVED' })}
                    className={`p-3 rounded-xl border flex items-center justify-center gap-2 text-xs font-bold transition cursor-pointer ${
                      reviewData.status === 'APPROVED'
                        ? 'bg-emerald-100 text-emerald-900 border-emerald-500 shadow-sm'
                        : 'bg-white text-stone-600 border-[#cde0d3] hover:bg-[#edf5ef]'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>Approve Enquiry</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setReviewData({ ...reviewData, status: 'REJECTED' })}
                    className={`p-3 rounded-xl border flex items-center justify-center gap-2 text-xs font-bold transition cursor-pointer ${
                      reviewData.status === 'REJECTED'
                        ? 'bg-rose-100 text-rose-900 border-rose-500 shadow-sm'
                        : 'bg-white text-stone-600 border-[#cde0d3] hover:bg-[#edf5ef]'
                    }`}
                  >
                    <XCircle className="w-4 h-4 text-rose-600" />
                    <span>Reject Enquiry</span>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Manager Remarks on Visit <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder="e.g. Visited the premises in Punjai Puliyampatti. Verified customer home and business stability. 5 members confirmed..."
                  value={reviewData.managerRemarks}
                  onChange={(e) => setReviewData({ ...reviewData, managerRemarks: e.target.value })}
                  className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-medium"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#dcebe0]">
                <button
                  type="button"
                  onClick={() => setReviewModalEnquiry(null)}
                  className="px-4 py-2 rounded-xl text-xs font-bold text-stone-600 hover:text-stone-900 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reviewMutation.isPending || !reviewData.managerRemarks}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white hover:from-emerald-600 hover:to-[#1f6337] shadow-sm transition cursor-pointer disabled:opacity-50"
                >
                  {reviewMutation.isPending ? 'Saving...' : 'Save Decision'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* FIELD STAFF MULTI-MEMBER KYC ENTRY MODAL */}
      {kycModalEnquiry && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/60 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] border border-[#cde0d3] rounded-2xl w-full max-w-3xl p-6 shadow-2xl relative my-6 max-h-[90vh] flex flex-col text-stone-900">
            {/* Header */}
            <div className="flex items-start justify-between border-b border-[#cde0d3] pb-3 shrink-0">
              <div>
                <h2 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <CreditCard className="w-5 h-5 text-amber-700" />
                  <span>Customer Group KYC Verification ({kycMembers.length} Members)</span>
                </h2>
                <p className="text-xs text-stone-500 mt-1 font-medium">
                  Visit approved by manager for <strong className="text-stone-800">{kycModalEnquiry.name}</strong> ({kycModalEnquiry.place}). Please enter verified KYC documents for all <strong className="text-stone-800">{kycMembers.length} group members</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setKycModalEnquiry(null)}
                className="text-stone-400 hover:text-stone-700 text-xl font-bold p-1 cursor-pointer"
              >
                &times;
              </button>
            </div>

            {/* Error banner */}
            {kycError && (
              <div className="mt-3 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs shrink-0 flex items-center justify-between font-medium">
                <span>{kycError}</span>
                <button
                  type="button"
                  onClick={() => setKycError('')}
                  className="text-stone-400 hover:text-rose-900 text-sm font-bold ml-2 cursor-pointer"
                >
                  &times;
                </button>
              </div>
            )}

            {/* Success message banner */}
            {memberSuccessMsg && (
              <div className="mt-3 p-3 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-bold shrink-0 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{memberSuccessMsg}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setMemberSuccessMsg('')}
                  className="text-stone-400 hover:text-emerald-950 text-sm font-bold cursor-pointer"
                >
                  &times;
                </button>
              </div>
            )}

            {/* Member Selector Tabs */}
            <div className="mt-3 p-2.5 bg-[#edf5ef] rounded-xl border border-[#cde0d3] shrink-0">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-bold text-amber-900 uppercase tracking-wider flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" />
                  <span>Group Members Checklist ({kycMembers.filter(isMemberKycComplete).length} of {kycMembers.length} Saved)</span>
                </span>
                <button
                  type="button"
                  onClick={handleAddMember}
                  className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-[#ffffff] text-amber-900 border border-[#cde0d3] hover:bg-[#edf5ef] transition flex items-center gap-1 cursor-pointer shadow-xs"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Member</span>
                </button>
              </div>

              <div className="flex gap-2 overflow-x-auto pb-1">
                {kycMembers.map((m, idx) => {
                  const isFilled = m.memberName && m.spouseName && m.nomineeName && m.smartCardNumber && m.aadharNumber && m.voterIdNumber && m.panNumber;
                  const isActive = activeMemberTab === idx;

                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setActiveMemberTab(idx);
                        setMemberSearchTerm('');
                        setIsMemberSearchOpen(false);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap cursor-pointer shrink-0 ${
                        isActive
                          ? 'bg-[#1f6337] text-white font-bold border border-emerald-800/60 shadow-xs'
                          : isFilled
                          ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                          : 'bg-white text-stone-600 border border-[#cde0d3] hover:bg-[#edf5ef]'
                      }`}
                    >
                      <span>Member #{idx + 1}{m.memberName ? `: ${m.memberName.split(' ')[0]}` : ''}</span>
                      {isFilled ? (
                        <span className={`text-[10px] font-black ${isActive ? 'text-emerald-200 dark:!text-emerald-200' : 'text-emerald-700 dark:!text-emerald-300'}`}>✓ Saved</span>
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Scrollable Form Body for Active Member */}
            <form onSubmit={handleKycSubmit} className="mt-4 space-y-4 text-xs overflow-y-auto pr-1 flex-1">
              {kycMembers[activeMemberTab] && (() => {
                const cur = kycMembers[activeMemberTab];

                return (
                  <div className="space-y-4 bg-[#f5faf6] p-4 rounded-xl border border-[#cde0d3]">
                    {/* Active member card banner */}
                    <div className="flex items-center justify-between border-b border-[#dcebe0] pb-2">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#1f6337] text-white border border-emerald-800/60 uppercase shadow-xs">
                          Member #{activeMemberTab + 1} of {kycMembers.length}
                        </span>
                        <span className="font-bold text-stone-900 text-xs">
                          {cur.memberName || 'New Member'}
                        </span>
                      </div>

                      {canDelete && kycMembers.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveMember(activeMemberTab)}
                          className="text-rose-600 hover:text-rose-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>

                    {/* Search Existing Customer Box */}
                    <div>
                      <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1 flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <Search className="w-3.5 h-3.5 text-stone-500" />
                          <span>Search Existing Customer (Auto-Fill Member #{activeMemberTab + 1})</span>
                        </span>
                        <span className="text-[10px] font-semibold text-stone-500">
                          {allCustomers.length} Customers in Master Directory
                        </span>
                      </label>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          placeholder="Search existing customer by Name, Mobile, Aadhaar, Smart Card, Voter ID, or ID..."
                          value={memberSearchTerm}
                          onChange={(e) => {
                            setMemberSearchTerm(e.target.value);
                            setIsMemberSearchOpen(true);
                          }}
                          onFocus={() => setIsMemberSearchOpen(true)}
                          className="w-full bg-white border border-[#cde0d3] rounded-xl pl-9 pr-8 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-medium"
                        />
                        {memberSearchTerm && (
                          <button
                            type="button"
                            onClick={() => {
                              setMemberSearchTerm('');
                              setIsMemberSearchOpen(false);
                            }}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 p-0.5 cursor-pointer text-sm font-bold"
                            title="Clear search"
                          >
                            &times;
                          </button>
                        )}

                        {isMemberSearchOpen && memberSearchTerm.trim() && (
                          <div className="absolute left-0 right-0 top-full mt-1.5 bg-white border border-[#cde0d3] rounded-xl shadow-xl z-50 max-h-64 overflow-y-auto divide-y divide-stone-100">
                            {filteredExistingCustomers.length > 0 ? (
                              filteredExistingCustomers.map((c: any) => (
                                <div
                                  key={c._id}
                                  onClick={() => {
                                    updateCurrentMember('memberName', c.name || '');
                                    updateCurrentMember('guardianRelation', c.guardianRelation || 'W/O');
                                    updateCurrentMember('spouseName', c.spouseName || '');
                                    updateCurrentMember('phone', c.phone || '');
                                    if (c.location?.lat != null) {
                                      updateCurrentMember('location', c.location);
                                      updateCurrentMember('locationText', formatLocationText(c.location));
                                    }
                                    updateCurrentMember('nomineeName', c.nomineeName || '');
                                    updateCurrentMember('nomineeRelationship', c.nomineeRelationship || 'Spouse');
                                    updateCurrentMember('smartCardNumber', c.smartCardNumber || '');
                                    updateCurrentMember('aadharNumber', c.aadharNumber || '');
                                    updateCurrentMember('voterIdNumber', c.voterIdNumber || '');
                                    updateCurrentMember('panNumber', c.panNumber || '');
                                    setMemberSearchTerm('');
                                    setIsMemberSearchOpen(false);
                                  }}
                                  className="p-3 hover:bg-amber-50/80 transition flex items-center justify-between cursor-pointer group"
                                >
                                  <div className="space-y-1">
                                    <div className="flex items-center gap-2">
                                      <span className="font-black text-stone-900 text-xs group-hover:text-[#164b29]">
                                        {c.name}
                                      </span>
                                      <span className="font-mono text-[10px] font-bold text-amber-900 bg-amber-100 px-1.5 py-0.2 rounded border border-amber-300" title={c.customerId}>
                                        {formatShortCustomerId(c.customerId)}
                                      </span>
                                      {c.area && (
                                        <span className="text-[10px] font-bold text-stone-500 bg-stone-100 px-1.5 py-0.2 rounded">
                                          📍 {c.area}
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[10px] text-stone-600 flex flex-wrap gap-2.5 font-medium">
                                      <span>📞 {c.phone || 'No phone'}</span>
                                      {c.spouseName && <span>💍 Spouse: {c.spouseName}</span>}
                                      {c.aadharNumber && <span>🆔 Aadhaar: {c.aadharNumber}</span>}
                                      {c.smartCardNumber && <span>💳 Smart: {c.smartCardNumber}</span>}
                                    </div>
                                  </div>

                                  <button
                                    type="button"
                                    className="shrink-0 px-3 py-1.5 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] text-white hover:from-emerald-600 hover:to-[#1f6337] font-bold text-[11px] rounded-lg shadow-2xs transition flex items-center gap-1 cursor-pointer"
                                  >
                                    <span>Select & Fill</span>
                                    <span>➔</span>
                                  </button>
                                </div>
                              ))
                            ) : (
                              <div className="p-4 text-center space-y-1">
                                <p className="text-xs font-bold text-stone-700">No matching customer found for "{memberSearchTerm}"</p>
                                <p className="text-[10px] text-stone-500">You can type this member's details manually below to record a new customer.</p>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Member & Spouse Details */}
                    <div>
                      <span className="text-[10px] font-bold text-amber-900 uppercase tracking-wider block mb-2 flex items-center gap-1">
                        <User className="w-3 h-3 text-amber-700" />
                        <span>Member & Family Information</span>
                      </span>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            Member Full Name <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="Enter member full name"
                            value={cur.memberName}
                            onChange={(e) => updateCurrentMember('memberName', e.target.value)}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-bold"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            Contact Phone No
                          </label>
                          <input
                            type="tel"
                            inputMode="numeric"
                            maxLength={10}
                            pattern="[0-9]{10}"
                            placeholder="10-digit mobile"
                            value={cur.phone || ''}
                            onChange={(e) => updateCurrentMember('phone', sanitizePhoneInput(e.target.value))}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-mono"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3">
                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            Relation (W/O / D/O)
                          </label>
                          <select
                            value={cur.guardianRelation || 'W/O'}
                            onChange={(e) => updateCurrentMember('guardianRelation', e.target.value as '' | 'W/O' | 'D/O' | 'S/O' | 'C/O')}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 focus:outline-hidden focus:border-emerald-600 font-bold"
                          >
                            <option value="W/O">W/O (Wife of / Husband)</option>
                            <option value="D/O">D/O (Daughter of / Father)</option>
                            <option value="S/O">S/O (Son of)</option>
                            <option value="C/O">C/O (Care of)</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            Spouse / Husband / Father Name <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="Enter spouse or father name"
                            value={cur.spouseName}
                            onChange={(e) => updateCurrentMember('spouseName', e.target.value)}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-medium"
                          />
                        </div>

                        <div className="sm:col-span-2">
                          <LocationInputField
                            label="Location (Lat, Lng)"
                            required
                            captureLabel="Add Location"
                            value={cur.locationText ?? formatLocationText(cur.location)}
                            onChange={(val) => {
                              const parsed = parseLocationInput(val);
                              setKycMembers(prev => {
                                const copy = [...prev];
                                if (copy[activeMemberTab]) {
                                  copy[activeMemberTab] = {
                                    ...copy[activeMemberTab],
                                    locationText: val,
                                    location: parsed ? { lat: parsed.lat, lng: parsed.lng } : null
                                  };
                                }
                                return copy;
                              });
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Nominee Details */}
                    <div>
                      <span className="text-[10px] font-bold text-amber-900 uppercase tracking-wider block mb-2 flex items-center gap-1">
                        <Heart className="w-3 h-3 text-rose-600" />
                        <span>Nominee Details</span>
                      </span>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            Nominee Full Name <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. Sangeetha, Prakash..."
                            value={cur.nomineeName}
                            onChange={(e) => updateCurrentMember('nomineeName', e.target.value)}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-medium"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            Nominee Relationship
                          </label>
                          <select
                            value={cur.nomineeRelationship || 'Spouse'}
                            onChange={(e) => updateCurrentMember('nomineeRelationship', e.target.value)}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 focus:outline-hidden focus:border-emerald-600 font-medium"
                          >
                            <option value="Spouse">Spouse (Husband / Wife)</option>
                            <option value="Mother">Mother</option>
                            <option value="Father">Father</option>
                            <option value="Son">Son</option>
                            <option value="Daughter">Daughter</option>
                            <option value="Brother">Brother</option>
                            <option value="Sister">Sister</option>
                            <option value="Other">Other</option>
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* KYC Identification */}
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-[10px] font-bold text-amber-900 uppercase tracking-wider flex items-center gap-1">
                          <CreditCard className="w-3 h-3 text-amber-700" />
                          <span>Mandatory Government KYC Identification</span>
                        </span>
                        <AadhaarUidaiLinkButton aadhaar={cur.aadharNumber} phone={cur.phone || kycModalEnquiry?.phone} />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            1. Smart Card Number (12 Chars) <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            maxLength={12}
                            placeholder="12-character Smart Card"
                            value={cur.smartCardNumber}
                            onChange={(e) => updateCurrentMember('smartCardNumber', sanitizeSmartCardInput(e.target.value))}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-mono font-bold uppercase"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            2. Aadhaar Number (12 Digits) <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            inputMode="numeric"
                            placeholder="12-digit Aadhaar"
                            value={cur.aadharNumber}
                            onChange={(e) => updateCurrentMember('aadharNumber', sanitizeAadhaarInput(e.target.value))}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-mono font-bold"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            3. Voter ID Number <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            placeholder="e.g. TN/12/345/678901"
                            value={cur.voterIdNumber}
                            onChange={(e) => updateCurrentMember('voterIdNumber', e.target.value.toUpperCase())}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-mono font-bold uppercase"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                            4. PAN Card Number (10 Chars) <span className="text-rose-500">*</span>
                          </label>
                          <input
                            type="text"
                            required
                            maxLength={10}
                            placeholder="10-char PAN (e.g. ABCDE1234F)"
                            value={cur.panNumber}
                            onChange={(e) => updateCurrentMember('panNumber', sanitizePanInput(e.target.value))}
                            className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-mono font-bold uppercase"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Dedicated Save Button for this Member's Field Visit */}
                    <div className="mt-4 p-3.5 bg-[#edf5ef] border border-[#cde0d3] rounded-xl flex flex-col sm:flex-row items-center justify-between gap-3 shadow-xs">
                      <div className="text-left">
                        <p className="text-xs font-black text-stone-900 flex items-center gap-2">
                          <MapPin className="w-4 h-4 text-amber-700 shrink-0" />
                          <span>Field Visit Verification for Member #{activeMemberTab + 1}: {cur.memberName || 'Prospect'}</span>
                        </p>
                        <p className="text-[11px] text-stone-600 mt-0.5 font-medium">
                          Save this member's verified details directly during their home visit. You can return later for other members.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={savingMemberIndex !== null || submitKycMutation.isPending}
                        onClick={handleSaveCurrentMember}
                        className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-black bg-gradient-to-r from-emerald-600 via-emerald-500 to-teal-600 text-white hover:brightness-105 shadow-md transition flex items-center justify-center gap-2 cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        {savingMemberIndex === (cur.memberIndex || activeMemberTab + 1) ? (
                          <span>Saving Member #{activeMemberTab + 1}...</span>
                        ) : (
                          <>
                            <CheckCircle2 className="w-4 h-4 text-white" />
                            <span>Save Member #{activeMemberTab + 1} KYC</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* Step Navigation buttons */}
                    <div className="flex items-center justify-between pt-2 border-t border-[#dcebe0]">
                      <button
                        type="button"
                        disabled={activeMemberTab === 0}
                        onClick={() => setActiveMemberTab(prev => Math.max(0, prev - 1))}
                        className="px-3 py-1.5 rounded-xl text-[11px] font-bold border border-[#cde0d3] bg-white text-stone-700 hover:bg-[#edf5ef] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Previous Member</span>
                      </button>

                      <span className="text-[10px] text-stone-500 font-mono font-bold">
                        Member {activeMemberTab + 1} of {kycMembers.length}
                      </span>

                      <button
                        type="button"
                        disabled={activeMemberTab === kycMembers.length - 1}
                        onClick={() => setActiveMemberTab(prev => Math.min(kycMembers.length - 1, prev + 1))}
                        className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-[#edf5ef] text-[#164b29] border border-[#cde0d3] hover:bg-[#dcebe0] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer"
                      >
                        <span>Next Member</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Group Remarks */}
              <div className="pt-2">
                <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Field Verification Remarks / Notes for the Group
                </label>
                <textarea
                  rows={2}
                  placeholder="Notes from group customer verification at site..."
                  value={kycRemarks}
                  onChange={(e) => setKycRemarks(e.target.value)}
                  className="w-full bg-white border border-[#cde0d3] rounded-xl px-3 py-2 text-xs text-stone-900 placeholder-stone-400 focus:outline-hidden focus:border-emerald-600 font-medium"
                />
              </div>

              {/* Footer Buttons */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-3 border-t border-[#dcebe0] shrink-0">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setKycModalEnquiry(null)}
                    className="px-4 py-2 rounded-xl text-xs font-bold text-stone-600 hover:text-stone-900 border border-[#cde0d3] bg-white hover:bg-stone-50 cursor-pointer"
                  >
                    Close / Done for Now
                  </button>
                  <span className="text-[10px] text-stone-500 italic hidden sm:inline">
                    Saved members are safely preserved in database.
                  </span>
                </div>
                <button
                  type="submit"
                  disabled={submitKycMutation.isPending || savingMemberIndex !== null}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-black bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white hover:from-emerald-600 hover:to-[#1f6337] shadow-md shadow-emerald-950/20 transition cursor-pointer font-black disabled:opacity-50"
                >
                  {submitKycMutation.isPending ? 'Saving All Members...' : `Save All & Submit Group KYC (${kycMembers.length} Members)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default LoanEnquiries;
