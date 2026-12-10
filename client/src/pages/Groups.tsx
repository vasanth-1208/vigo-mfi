import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { FolderTree, Plus, Search, Calendar, MapPin, UserCheck, ArrowUpRight, Phone, Edit3, X, Eye, EyeOff, ChevronDown, ChevronUp } from 'lucide-react';
import { api } from '../services/api';
import { useBranch, useAuth } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { useProgressiveRender } from '../utils/useProgressiveRender';
import { formatMonthlyScheduleLabel } from '../utils/scheduleLabel';
import { ShowFilterBar } from '../components/ShowFilterBar';

const WEEKDAYS = ['ALL', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY', 'MONTHLY'];

export const Groups: React.FC = () => {
  const { user, isStaff } = useAuth();
  const { selectedBranchId, selectedBranch, isReadOnlyBranch } = useBranch();
  const isConsolidated = selectedBranchId === 'ALL' || isReadOnlyBranch;
  const { canCreate } = usePagePermission('groups');
  const queryClient = useQueryClient();
  const [selectedDay, setSelectedDay] = useState('ALL');
  const [search, setSearch] = useState('');
  const [staffFilter, setStaffFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<'LIVE' | 'CLOSED' | 'ALL'>('LIVE');
  const [expandedGroupIds, setExpandedGroupIds] = useState<Record<string, boolean>>({});
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState({
    name: '',
    collectionDay: 'MONDAY',
    headName: '',
    headPhone: '',
    area: '',
    staffId: '',
    staffName: '',
    cycle: 1
  });

  // Edit Group Modal State (Manager & Admin)
  const [editingGroup, setEditingGroup] = useState<any | null>(null);
  const [editGroupForm, setEditGroupForm] = useState({
    name: '',
    groupCode: 1,
    collectionDay: 'MONDAY',
    headName: '',
    headPhone: '',
    area: '',
    staffId: '',
    staffName: '',
    cycle: 1,
    status: 'LIVE'
  });
  const [editGroupError, setEditGroupError] = useState('');

  const [todayWeekday] = useState<string>(() => ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][new Date(Date.now() + 5.5 * 3600 * 1000).getUTCDay()]);

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', selectedBranchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: selectedBranchId }),
    enabled: !isStaff,
    staleTime: 5 * 60 * 1000
  });

  const [createGroupError, setCreateGroupError] = useState('');

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['groups', selectedBranchId, selectedDay, search, staffFilter, user?.role, user?.username],
    queryFn: () => api.getGroups({
      branchId: selectedBranchId,
      collectionDay: selectedDay !== 'ALL' ? selectedDay : undefined,
      staffId: staffFilter !== 'ALL' ? staffFilter : undefined,
      search
    })
  });

  const createGroupMutation = useMutation({
    mutationFn: (newGrp: any) => api.createGroup(newGrp),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      setIsModalOpen(false);
      setCreateGroupError('');
      setFormData({ name: '', collectionDay: 'MONDAY', headName: '', headPhone: '', area: '', staffId: '', staffName: '', cycle: 1 });
    },
    onError: (err: any) => {
      setCreateGroupError(err?.message || 'Failed to create group');
    }
  });

  const updateGroupMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateGroup(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      setEditingGroup(null);
      setEditGroupError('');
    },
    onError: (err: any) => {
      setEditGroupError(err.message || 'Failed to update group');
    }
  });

  const handleOpenEdit = (g: any) => {
    setEditingGroup(g);
    setEditGroupForm({
      name: g.name || '',
      groupCode: g.groupCode || 1,
      collectionDay: g.collectionDay || 'MONDAY',
      headName: g.headName || '',
      headPhone: g.headPhone || '',
      area: g.area || '',
      staffId: g.staffId?._id ? String(g.staffId._id) : (g.staffId ? String(g.staffId) : ''),
      staffName: g.staffName || '',
      cycle: g.cycle || 1,
      status: g.status || 'LIVE'
    });
    setEditGroupError('');
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editGroupForm.name) {
      setEditGroupError('Group name is required');
      return;
    }
    updateGroupMutation.mutate({
      id: editingGroup._id,
      data: editGroupForm
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateGroupError('');
    if (!formData.name.trim()) {
      setCreateGroupError('Group name is required.');
      return;
    }
    if (isConsolidated) {
      setCreateGroupError('Select a specific branch (not Consolidated) before creating a group.');
      return;
    }
    createGroupMutation.mutate({
      ...formData,
      name: formData.name.trim(),
      cycle: Math.max(1, Number(formData.cycle) || 1),
      branchId: selectedBranchId
    });
  };

  const rawGroups = data?.groups || [];

  const [showClosed, setShowClosed] = useState(false);

  // Filter groups: backend already scopes staff & assigned loan groups; client hides CLOSED in staff view
  const filteredGroups = rawGroups.filter((g: any) => {
    if (isStaff && g.status === 'CLOSED') return false;
    return true;
  });

  const { totalClosedCount, groups } = useMemo(() => {
    const closedCount = filteredGroups.filter((g: any) => g.status === 'CLOSED').length;
    let list = [...filteredGroups];
    if (statusFilter === 'CLOSED') {
      list = list.filter((g: any) => g.status === 'CLOSED');
    } else if (statusFilter === 'LIVE') {
      list = list.filter((g: any) => g.status !== 'CLOSED');
    } else if (showClosed) {
      list.sort((a: any, b: any) => {
        const aClosed = a.status === 'CLOSED' ? 1 : 0;
        const bClosed = b.status === 'CLOSED' ? 1 : 0;
        return bClosed - aClosed;
      });
    }
    return { totalClosedCount: closedCount, groups: list };
  }, [filteredGroups, showClosed, statusFilter]);

  const visibleGroupCount = useProgressiveRender(groups.length, 12, 18, Boolean(search.trim()));
  const renderedGroups = useMemo(() => groups.slice(0, visibleGroupCount), [groups, visibleGroupCount]);

  const getMasonryCols = () => {
    if (typeof window === 'undefined') return 3;
    if (window.innerWidth >= 1024) return 3;
    if (window.innerWidth >= 768) return 2;
    return 1;
  };
  const [columnCount, setColumnCount] = useState<number>(getMasonryCols);

  useEffect(() => {
    const onResize = () => setColumnCount(getMasonryCols());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const masonryColumns = useMemo(() => {
    const cols: any[][] = Array.from({ length: columnCount }, () => []);
    renderedGroups.forEach((g: any, idx: number) => {
      cols[idx % columnCount].push(g);
    });
    return cols;
  }, [renderedGroups, columnCount]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">
            {isStaff ? 'My Assigned Groups & Routes' : 'Customer Groups & Routes'}
          </h2>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            {isStaff
              ? 'Active borrowing circles assigned to you for weekly field collections and route registers'
              : 'Organize borrowing circles by weekday collection routes, assign group heads and field collection officers'}
          </p>
        </div>

        {/* Action Buttons: Settled Groups Toggle + Create Group */}
        <div className="flex items-center gap-2">
          {!isStaff && (
            <button
              type="button"
              onClick={() => {
                const next = !showClosed;
                setShowClosed(next);
                setStatusFilter(next ? 'ALL' : 'LIVE');
              }}
              className={`px-3 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer shadow-xs border shrink-0 ${
                showClosed || statusFilter === 'CLOSED' || statusFilter === 'ALL'
                  ? 'bg-[#1f6337] text-white border-emerald-800/60'
                  : 'bg-white text-stone-700 border-[#cde0d3] hover:bg-[#edf5ef]'
              }`}
              title={showClosed ? "Hide closed groups (Closed shown at top)" : "Show closed groups (Closed currently hidden)"}
            >
              {showClosed ? <Eye className="w-3.5 h-3.5 text-amber-400" /> : <EyeOff className="w-3.5 h-3.5 text-stone-500" />}
              <span>{showClosed ? 'Closed Groups (Shown)' : 'Closed Groups (Hidden)'}</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-black ${
                showClosed ? 'bg-amber-400 text-stone-950 dark:!text-[#0c2215]' : 'bg-[#dcebe0] text-stone-700 dark:!text-emerald-100'
              }`}>
                {totalClosedCount}
              </span>
            </button>
          )}

          {/* Create Group Button (Requires DELETE permission - creating comes under DELETE) */}
          {canCreate && !isConsolidated && (
            <button
              onClick={() => setIsModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create New Group</span>
            </button>
          )}
        </div>
      </div>

      {/* Div 1: Weekday Route Tabs */}
      <div className="flex items-center gap-1.5 flex-wrap bg-[#f9fcfa] p-2 rounded-2xl border border-[#cde0d3] shadow-2xs">
        {WEEKDAYS.map((day) => {
          const isToday = day === todayWeekday;
          const isSelected = selectedDay === day;

          return (
            <button
              key={day}
              onClick={() => setSelectedDay(day)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
                isSelected
                  ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                  : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
              }`}
            >
              <span>{day === 'ALL' ? 'All Routes' : day}</span>
              {isToday && (
                <span className={`text-[9px] px-1.5 py-0.2 rounded-md font-black tracking-wide uppercase ${
                  isSelected ? 'bg-amber-400 text-stone-950 dark:!text-[#0c2215]' : 'bg-amber-100 text-amber-900 dark:!text-amber-300 border border-amber-300'
                }`}>
                  Today Working
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Div 2: Search & Show Filters */}
      <div className="glass-card p-3 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search group name, head, or area..."
            className="w-full pl-9 pr-4 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
          />
        </div>

        <ShowFilterBar
          staffList={!isStaff ? (staffUsersData?.users || []) : undefined}
          staffValue={staffFilter}
          onStaffChange={!isStaff ? setStaffFilter : undefined}
          statusValue={statusFilter}
          onStatusChange={(val) => {
            const v = val as 'LIVE' | 'CLOSED' | 'ALL';
            setStatusFilter(v);
            setShowClosed(v !== 'LIVE');
          }}
          statusOptions={[
            { value: 'LIVE', label: 'LIVE Groups' },
            { value: 'CLOSED', label: 'CLOSED Groups' },
            { value: 'ALL', label: 'All Statuses' }
          ]}
        />
      </div>

      {/* Grid of Groups */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
        {isLoading ? (
          <>
            {[1, 2, 3, 4, 5, 6].map((idx) => (
              <div key={idx} className="glass-skeleton p-5 rounded-2xl space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-2 flex-1">
                    <div className="h-5 w-44 bg-stone-300 dark:bg-stone-700 rounded-full" />
                    <div className="h-5 w-36 bg-stone-300 dark:bg-stone-700 rounded-md" />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="h-5 w-12 bg-emerald-500/20 rounded-full" />
                    <div className="w-7 h-7 bg-stone-200 dark:bg-stone-800 rounded-lg" />
                  </div>
                </div>
              </div>
            ))}
          </>
        ) : isError ? (
          <div className="col-span-full py-12 text-center text-xs text-rose-600 font-bold bg-rose-50/70 dark:bg-rose-950/30 rounded-2xl border border-rose-300 dark:border-rose-800">
            {(error as any)?.message || 'Failed to load groups. Please try again.'}
          </div>
        ) : renderedGroups.length > 0 ? (
          masonryColumns.map((colGroups, colIdx) => (
            <div key={`grp-col-${colIdx}`} className="flex flex-col gap-4">
              {colGroups.map((g: any) => {
            const isBusinessLoanGroup = Number(g.groupCode) >= 9000;
            const grpBranchCode = (g.branchId?.code || selectedBranch?.code || '').toUpperCase();
            const isExpanded = Boolean(expandedGroupIds[g._id]);
            return (
            <div
              key={g._id}
              className="glass-card perf-list-card p-5 rounded-2xl"
            >
              <button
                type="button"
                onClick={() => setExpandedGroupIds(prev => ({ ...prev, [g._id]: !isExpanded }))}
                className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                aria-expanded={isExpanded}
              >
                <div className="min-w-0">
                  <span 
                    title={g.cycle === 1 ? 'Cycle 1: Initial loan round' : `Cycle ${g.cycle}: Renewal loan round after successfully clearing previous cycle`}
                    className="font-mono text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs inline-flex items-center gap-1.5 flex-wrap"
                  >
                    <span>
                      {isBusinessLoanGroup
                        ? `${grpBranchCode ? `VIGO-${grpBranchCode}-` : ''}BL-${g.groupCode ?? ''}`
                        : `${grpBranchCode ? `VIGO-${grpBranchCode}-` : ''}GRP-${String(g.groupCode ?? 0).padStart(3, '0')}`}
                    </span>
                    <span className="text-amber-300 dark:!text-amber-300">•</span>
                    <span className="text-amber-200 dark:!text-amber-200">
                      {isBusinessLoanGroup ? 'Business Loan' : (g.cycle === 1 ? 'Cycle 1 (Fresh)' : `Cycle ${g.cycle} (Renewal)`)}
                    </span>
                  </span>
                  <h3 className="text-base font-black text-stone-900 mt-2">{g.name}</h3>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full ${
                    g.status === 'LIVE' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-stone-100 text-stone-700 border border-stone-300'
                  }`}>
                    {g.status}
                  </span>
                  <span className="p-1.5 rounded-lg bg-[#edf5ef] border border-[#cde0d3] text-[#164b29]">
                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </span>
                </div>
              </button>

              {isExpanded && (
                <div className="mt-3 space-y-3">
                  <div className="space-y-1.5 text-xs text-stone-600 pt-2 border-t border-[#dcebe0]">
                    <div className="flex items-center justify-between">
                      <span className="text-stone-500 flex items-center gap-1 font-medium">
                        <Calendar className="w-3.5 h-3.5 text-amber-700" />
                        <span>Collection Day:</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                        <span className="font-bold text-[#164b29] dark:!text-[#ecc26a] uppercase">{g.collectionDay}</span>
                        {formatMonthlyScheduleLabel(g) && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-indigo-100 text-indigo-800 border border-indigo-300">
                            {formatMonthlyScheduleLabel(g)}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-stone-500 flex items-center gap-1 font-medium">
                        <MapPin className="w-3.5 h-3.5 text-amber-700" />
                        <span>Area:</span>
                      </span>
                      <span className="font-bold text-stone-800">{g.area || '-'}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-stone-500 flex items-center gap-1 font-medium">
                        <UserCheck className="w-3.5 h-3.5 text-amber-700" />
                        <span>Staff Collector:</span>
                      </span>
                      <span className="font-bold text-stone-800">{g.staffName || 'Unassigned'}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-stone-500 font-medium shrink-0">Group Head:</span>
                      <div className="font-bold text-stone-800 flex items-center gap-1.5 flex-wrap justify-end">
                        <span>{g.headName || '-'}</span>
                        {g.headPhone && !/^[-—\s]*$|^(no phone|n\/a|none)$/i.test(g.headPhone) && (
                          g.headPhone.split(/[/,]/).map((rawPh: string, pIdx: number) => {
                            const trimmed = rawPh.trim();
                            const digits = trimmed.replace(/[^0-9+]/g, '');
                            if (!digits) return null;
                            return (
                              <a
                                key={pIdx}
                                href={`tel:${digits}`}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-[#edf5ef] hover:bg-emerald-50 text-emerald-800 hover:text-emerald-900 font-mono text-[11px] font-bold rounded border border-[#cde0d3] hover:border-emerald-300 transition cursor-pointer"
                                title={`Click to call ${g.headName} (${trimmed})`}
                              >
                                <Phone className="w-2.5 h-2.5 text-emerald-600" />
                                <span>{trimmed}</span>
                              </a>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[#dcebe0] flex items-center justify-between gap-2">
                    <span className="text-xs text-stone-500 font-bold shrink-0">
                      {g.totalMembers || 0} Members
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap justify-end">
                      <Link
                        to={`/groups/${g._id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#edf5ef] hover:bg-[#dcebe0] text-[#164b29] font-bold rounded-lg text-xs border border-[#cde0d3] transition cursor-pointer"
                        title="View details"
                      >
                        <span>Details</span>
                        <ArrowUpRight className="w-3.5 h-3.5 text-amber-700" />
                      </Link>

                      {getPageCapabilities(user, 'groups', extractBranchId(g.branchId) || selectedBranchId).canEdit && (
                        <button
                          onClick={() => handleOpenEdit(g)}
                          className="inline-flex items-center gap-1 px-2 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-lg text-xs border border-amber-300 transition cursor-pointer"
                          title="Edit Group (All Fields)"
                        >
                          <Edit3 className="w-3.5 h-3.5 text-amber-700" />
                          <span>Edit</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
            );
          })}
            </div>
          ))
        ) : (
          <div className="col-span-full py-12 text-center text-xs text-stone-400 font-medium bg-white/70 dark:bg-[#112419]/70 backdrop-blur-xs rounded-2xl border border-[#cde0d3]/80 dark:border-emerald-900/40 shadow-xs">
            {isStaff
              ? 'No active groups currently assigned to you matching this filter.'
              : 'No groups found matching filter.'}
          </div>
        )}
      </div>

      {/* New Group Modal - Requires DELETE permission (create) */}
      {isModalOpen && canCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 backdrop-blur-xs overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <FolderTree className="w-5 h-5 text-amber-700" />
                  <span>Create New Group</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Establish a new joint liability collection group.
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setIsModalOpen(false); setCreateGroupError(''); }}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {createGroupError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {createGroupError}
              </p>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-bold text-stone-800 mb-1">Group Name *</label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="Enter group name and number"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Collection Day *</label>
                  <select
                    value={formData.collectionDay}
                    onChange={(e) => setFormData({ ...formData, collectionDay: e.target.value as any })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-800 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="MONDAY">MONDAY</option>
                    <option value="TUESDAY">TUESDAY</option>
                    <option value="WEDNESDAY">WEDNESDAY</option>
                    <option value="THURSDAY">THURSDAY</option>
                    <option value="FRIDAY">FRIDAY</option>
                    <option value="SATURDAY">SATURDAY</option>
                    <option value="SUNDAY">SUNDAY</option>
                    <option value="MONTHLY">MONTHLY</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Loan Cycle</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={formData.cycle || ''}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      setFormData({ ...formData, cycle: Number.isNaN(v) ? 0 : v });
                    }}
                    onBlur={() => setFormData((prev) => ({ ...prev, cycle: Math.min(10, Math.max(1, prev.cycle || 1)) }))}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Operational Area</label>
                <input
                  type="text"
                  value={formData.area}
                  onChange={(e) => setFormData({ ...formData, area: e.target.value })}
                  placeholder="e.g. PONNAYUR, SOMANDURAI"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Assigned Staff / Collector</label>
                <select
                  value={formData.staffId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const matched = (staffUsersData?.users || []).find((u: any) => String(u._id) === nextId);
                    setFormData({
                      ...formData,
                      staffId: nextId,
                      staffName: matched?.name || ''
                    });
                  }}
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                >
                  <option value="">-- Unassigned --</option>
                  {(staffUsersData?.users || []).map((u: any) => (
                    <option key={u._id} value={u._id}>{u.name}</option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Head Name</label>
                  <input
                    type="text"
                    value={formData.headName}
                    onChange={(e) => setFormData({ ...formData, headName: e.target.value })}
                    placeholder="Head name"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Head Phone</label>
                  <input
                    type="text"
                    value={formData.headPhone}
                    onChange={(e) => setFormData({ ...formData, headPhone: e.target.value })}
                    placeholder="10-digit number"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createGroupMutation.isPending}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  {createGroupMutation.isPending ? 'Creating...' : 'Create Group'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Group Modal (Manager & Admin - All Fields) */}
      {editingGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 backdrop-blur-xs overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <FolderTree className="w-5 h-5 text-amber-700" />
                  <span>Edit Group #{editingGroup.groupCode}: {editingGroup.name}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update group details, route day, area, staff collector, head details, and status.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingGroup(null)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editGroupError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {editGroupError}
              </p>
            )}

            <form onSubmit={handleEditSubmit} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-bold text-stone-800 mb-1">Group Name *</label>
                  <input
                    type="text"
                    required
                    value={editGroupForm.name}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, name: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Code / Number *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={editGroupForm.groupCode || ''}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      setEditGroupForm({ ...editGroupForm, groupCode: Number.isNaN(v) ? 0 : v });
                    }}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Collection Day *</label>
                  <select
                    value={editGroupForm.collectionDay}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, collectionDay: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="MONDAY">MONDAY</option>
                    <option value="TUESDAY">TUESDAY</option>
                    <option value="WEDNESDAY">WEDNESDAY</option>
                    <option value="THURSDAY">THURSDAY</option>
                    <option value="FRIDAY">FRIDAY</option>
                    <option value="SATURDAY">SATURDAY</option>
                    <option value="SUNDAY">SUNDAY</option>
                    <option value="MONTHLY">MONTHLY</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Operational Area / Village</label>
                  <input
                    type="text"
                    value={editGroupForm.area}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, area: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Staff Collector</label>
                  <select
                    value={editGroupForm.staffId || (editGroupForm.staffName ? '__LEGACY__' : '')}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      if (nextId === '__LEGACY__') return;
                      const matched = (staffUsersData?.users || []).find((u: any) => String(u._id) === nextId);
                      setEditGroupForm({
                        ...editGroupForm,
                        staffId: nextId,
                        staffName: matched?.name || ''
                      });
                    }}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="">-- Unassigned --</option>
                    {!editGroupForm.staffId && editGroupForm.staffName && (
                      <option value="__LEGACY__">{editGroupForm.staffName} (Unlinked)</option>
                    )}
                    {(staffUsersData?.users || []).map((u: any) => (
                      <option key={u._id} value={u._id}>{u.name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Head Leader Name</label>
                  <input
                    type="text"
                    value={editGroupForm.headName}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, headName: e.target.value })}
                    placeholder="e.g. KAVITHA.M"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Head Phone</label>
                  <input
                    type="text"
                    value={editGroupForm.headPhone}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, headPhone: e.target.value })}
                    placeholder="10-digit number"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Lending Cycle</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={editGroupForm.cycle || ''}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      setEditGroupForm({ ...editGroupForm, cycle: Number.isNaN(v) ? 0 : v });
                    }}
                    onBlur={() => setEditGroupForm((prev) => ({ ...prev, cycle: Math.min(10, Math.max(1, prev.cycle || 1)) }))}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Status</label>
                  <select
                    value={editGroupForm.status}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, status: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="LIVE">LIVE (Active)</option>
                    <option value="CLOSED">CLOSED (Completed)</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setEditingGroup(null)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateGroupMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  {updateGroupMutation.isPending ? 'Saving...' : 'Save Group Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
