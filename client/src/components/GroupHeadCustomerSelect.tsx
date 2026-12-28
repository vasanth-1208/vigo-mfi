import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Search, UserCheck, Users, X } from 'lucide-react';
import { api } from '../services/api';
import { formatShortCustomerId } from '../utils/loanNumber';

export interface GroupHeadSelection {
  headCustomerId: string;
  headName: string;
  headPhone: string;
}

export interface GroupHeadCustomerOption {
  _id: string;
  customerId?: string;
  name?: string;
  phone?: string;
}

interface GroupHeadCustomerSelectProps {
  branchId: string;
  groupId?: string;
  value: GroupHeadSelection;
  onChange: (next: GroupHeadSelection) => void;
  prioritizedMembers?: GroupHeadCustomerOption[];
  label?: string;
  existingDisplayCode?: string;
}

export const GroupHeadCustomerSelect: React.FC<GroupHeadCustomerSelectProps> = ({
  branchId,
  groupId,
  value,
  onChange,
  prioritizedMembers,
  label = 'Group Head Leader',
  existingDisplayCode
}) => {
  const [searchText, setSearchText] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [showAllBranchCustomers, setShowAllBranchCustomers] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const isExistingGroupMode = Boolean(groupId);
  const hasPreloadedMembers = Array.isArray(prioritizedMembers);

  useEffect(() => {
    setShowAllBranchCustomers(false);
    setSearchText('');
    setIsOpen(false);
  }, [groupId]);

  const { data: groupDetailData, isLoading: isLoadingGroupMembers } = useQuery({
    queryKey: ['groupHeadGroupMembers', groupId],
    queryFn: () => api.getGroup(groupId!),
    enabled: Boolean(groupId && !hasPreloadedMembers),
    staleTime: 2 * 60 * 1000
  });

  const groupMembers = useMemo<GroupHeadCustomerOption[]>(() => {
    const map = new Map<string, GroupHeadCustomerOption>();
    const addMember = (m: any) => {
      if (!m || typeof m !== 'object' || !m._id) return;
      const id = String(m._id);
      if (!map.has(id)) {
        map.set(id, {
          _id: id,
          customerId: m.customerId,
          name: m.name,
          phone: m.phone
        });
      }
    };

    if (hasPreloadedMembers) {
      for (const m of prioritizedMembers || []) addMember(m);
    } else if (groupDetailData) {
      for (const m of groupDetailData.members || []) addMember(m);
      for (const l of groupDetailData.loans || []) addMember(l?.customerId);
    }

    return Array.from(map.values()).sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''))
    );
  }, [hasPreloadedMembers, prioritizedMembers, groupDetailData]);

  const needBranchCustomers = Boolean(
    branchId &&
      branchId !== 'ALL' &&
      (!isExistingGroupMode || showAllBranchCustomers)
  );

  const { data: branchCustomersData, isLoading: isLoadingBranch } = useQuery({
    queryKey: ['groupHeadCustomerOptions', branchId],
    queryFn: () => api.getCustomers({ branchId, limit: 5000, compact: 'true' }),
    enabled: needBranchCustomers,
    staleTime: 5 * 60 * 1000
  });

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const memberIdSet = useMemo(() => new Set(groupMembers.map((m) => String(m._id))), [groupMembers]);

  const allOptions = useMemo(() => {
    if (isExistingGroupMode && !showAllBranchCustomers) {
      return groupMembers;
    }
    const merged = new Map<string, GroupHeadCustomerOption>();
    for (const m of groupMembers) merged.set(String(m._id), m);
    for (const c of branchCustomersData?.customers || []) {
      if (c?._id) merged.set(String(c._id), c);
    }
    return Array.from(merged.values());
  }, [isExistingGroupMode, showAllBranchCustomers, groupMembers, branchCustomersData]);

  const selectedCustomer = useMemo(() => {
    if (!value.headCustomerId) return null;
    return (
      groupMembers.find((c) => String(c._id) === String(value.headCustomerId)) ||
      allOptions.find((c) => String(c._id) === String(value.headCustomerId)) ||
      null
    );
  }, [groupMembers, allOptions, value.headCustomerId]);

  const filteredOptions = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = allOptions.filter((c) => {
      if (!q) return true;
      const name = String(c.name || '').toLowerCase();
      const phone = String(c.phone || '').toLowerCase();
      const cid = String(c.customerId || '').toLowerCase();
      const shortCid = formatShortCustomerId(c.customerId || '').toLowerCase();
      return name.includes(q) || phone.includes(q) || cid.includes(q) || shortCid.includes(q);
    });
    list.sort((a, b) => {
      const aMem = memberIdSet.has(String(a._id)) ? 0 : 1;
      const bMem = memberIdSet.has(String(b._id)) ? 0 : 1;
      if (aMem !== bMem) return aMem - bMem;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    return isExistingGroupMode && !showAllBranchCustomers ? list : list.slice(0, 40);
  }, [allOptions, memberIdSet, searchText, isExistingGroupMode, showAllBranchCustomers]);

  const displayCid = selectedCustomer?.customerId
    ? formatShortCustomerId(selectedCustomer.customerId)
    : existingDisplayCode
    ? formatShortCustomerId(existingDisplayCode)
    : '';

  const isLoading = isLoadingGroupMembers || (needBranchCustomers && isLoadingBranch);

  const handleSelect = (c: GroupHeadCustomerOption) => {
    onChange({
      headCustomerId: String(c._id),
      headName: String(c.name || '').trim(),
      headPhone: String(c.phone || '').trim()
    });
    setSearchText('');
    setIsOpen(false);
  };

  const handleClear = () => {
    onChange({ headCustomerId: '', headName: '', headPhone: '' });
    setSearchText('');
  };

  return (
    <div ref={containerRef} className="sm:col-span-2 relative space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label className="block font-bold text-stone-800">{label}</label>
        {isExistingGroupMode && (
          <span className="text-[10px] font-bold text-emerald-800 flex items-center gap-1">
            <Users className="w-3 h-3" />
            <span>
              {showAllBranchCustomers
                ? 'All Branch Customers'
                : `${groupMembers.length} Group Member${groupMembers.length === 1 ? '' : 's'}`}
            </span>
          </span>
        )}
      </div>

      {value.headCustomerId ? (
        <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50/70 border border-emerald-300 text-stone-900">
          <div className="min-w-0 flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-emerald-700 shrink-0" />
            <div className="min-w-0">
              <div className="font-bold text-xs truncate">
                {selectedCustomer?.name || value.headName || 'Selected Customer'}
                {displayCid && (
                  <span className="ml-1.5 font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-200">
                    {displayCid}
                  </span>
                )}
              </div>
              <div className="text-[11px] font-mono text-stone-600">
                Phone: {selectedCustomer?.phone || value.headPhone || 'No phone on file'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setIsOpen((prev) => !prev)}
              className="px-2 py-1 rounded-lg text-[11px] font-bold text-emerald-900 hover:bg-emerald-100 transition cursor-pointer"
            >
              Change
            </button>
            <button
              type="button"
              onClick={handleClear}
              aria-label="Clear selected group head"
              className="p-1 rounded-lg text-stone-400 hover:text-rose-700 hover:bg-rose-50 transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ) : (
        value.headName && (
          <div className="px-3 py-1.5 rounded-xl bg-emerald-50/40 border border-dashed border-emerald-300 text-[11px] text-emerald-900 flex items-center justify-between gap-2">
            <span>
              Unlinked legacy head: <strong>{value.headName}</strong>
              {value.headPhone ? ` (${value.headPhone})` : ''} — pick member below to link
            </span>
            <button
              type="button"
              onClick={handleClear}
              className="text-stone-400 hover:text-rose-700 cursor-pointer shrink-0"
              aria-label="Clear legacy head"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )
      )}

      {(!value.headCustomerId || isOpen) && (
        <div className="relative">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 pointer-events-none" />
            <input
              type="text"
              value={searchText}
              onFocus={() => setIsOpen(true)}
              onChange={(e) => {
                setSearchText(e.target.value);
                setIsOpen(true);
              }}
              placeholder={
                isExistingGroupMode && !showAllBranchCustomers
                  ? 'Select or filter this group member...'
                  : branchId && branchId !== 'ALL'
                  ? 'Search branch customer by name, CUST ID, or phone...'
                  : 'Select a specific branch to search customers'
              }
              disabled={!isExistingGroupMode && (!branchId || branchId === 'ALL')}
              className="w-full pl-8 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600 disabled:bg-stone-100 disabled:cursor-not-allowed"
            />
          </div>

          {isOpen && (isExistingGroupMode || (branchId && branchId !== 'ALL')) && (
            <div className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-y-auto bg-white border border-[#cde0d3] rounded-xl shadow-xl divide-y divide-[#e9f2ec]">
              {isLoading && filteredOptions.length === 0 ? (
                <div className="px-3 py-2.5 text-[11px] text-stone-500">Loading members...</div>
              ) : filteredOptions.length === 0 ? (
                <div className="px-3 py-2.5 text-[11px] text-stone-500">
                  {isExistingGroupMode && !showAllBranchCustomers && groupMembers.length === 0
                    ? 'No members in this group yet.'
                    : 'No matching customer found.'}
                </div>
              ) : (
                filteredOptions.map((c) => {
                  const isSelected = String(c._id) === String(value.headCustomerId);
                  const isMember = memberIdSet.has(String(c._id));
                  return (
                    <button
                      key={c._id}
                      type="button"
                      onClick={() => handleSelect(c)}
                      className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 hover:bg-[#edf5ef] transition cursor-pointer ${
                        isSelected ? 'bg-emerald-50' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-xs text-stone-900 truncate flex items-center gap-1.5">
                          <span className="truncate">{c.name || 'Unnamed'}</span>
                          {isMember && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-emerald-100 text-emerald-900 border border-emerald-300 shrink-0">
                              Member
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-stone-500 font-mono">
                          {c.customerId ? formatShortCustomerId(c.customerId) : ''}
                          {c.phone ? ` • ${c.phone}` : ' • No phone'}
                        </div>
                      </div>
                      {isSelected && <Check className="w-4 h-4 text-emerald-700 shrink-0" />}
                    </button>
                  );
                })
              )}

              {isExistingGroupMode && branchId && branchId !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setShowAllBranchCustomers((prev) => !prev)}
                  className="w-full text-center px-3 py-2 text-[11px] font-bold text-emerald-800 bg-[#edf5ef] hover:bg-emerald-100/70 transition cursor-pointer"
                >
                  {showAllBranchCustomers
                    ? `Show Only This Group's Members (${groupMembers.length})`
                    : 'Not listed? Search all branch customers...'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
