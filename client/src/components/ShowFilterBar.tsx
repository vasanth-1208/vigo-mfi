import React from 'react';
import { Filter, UserCheck } from 'lucide-react';

export interface StaffOption {
  _id: string;
  name?: string;
  username?: string;
}

export interface StatusOption {
  value: string;
  label: string;
}

interface ShowFilterBarProps {
  label?: string;
  staffList?: StaffOption[];
  staffValue?: string;
  onStaffChange?: (value: string) => void;
  staffAllLabel?: string;
  statusOptions?: StatusOption[];
  statusValue?: string;
  onStatusChange?: (value: string) => void;
  extraSlot?: React.ReactNode;
  className?: string;
}

export const ShowFilterBar: React.FC<ShowFilterBarProps> = ({
  label = 'Show:',
  staffList,
  staffValue = 'ALL',
  onStaffChange,
  staffAllLabel = 'All Staff / Collectors',
  statusOptions,
  statusValue = 'ALL',
  onStatusChange,
  extraSlot,
  className = ''
}) => {
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <span className="text-[11px] font-black uppercase tracking-wider text-[#164b29] dark:text-[#ecc26a] flex items-center gap-1 shrink-0">
        <Filter className="w-3.5 h-3.5 text-[#1f6337] dark:text-[#ecc26a]" />
        <span>{label}</span>
      </span>

      {onStaffChange && (
        <div className="relative flex items-center bg-white dark:bg-[#173122] border border-[#cde0d3] dark:border-emerald-800/50 rounded-xl px-2.5 py-1.5 shadow-2xs">
          <UserCheck className="w-3.5 h-3.5 text-[#1f6337] dark:text-[#ecc26a] mr-1.5 shrink-0 pointer-events-none" />
          <select
            aria-label="Filter by assigned staff"
            value={staffValue}
            onChange={(e) => onStaffChange(e.target.value)}
            className="bg-transparent text-xs font-bold text-[#102418] dark:text-emerald-100 focus:outline-none cursor-pointer pr-2"
          >
            <option value="ALL">{staffAllLabel}</option>
            {(staffList || []).map((s) => (
              <option key={s._id} value={s._id}>
                {s.name || s.username || 'Staff'}
              </option>
            ))}
          </select>
        </div>
      )}

      {onStatusChange && statusOptions && statusOptions.length > 0 && (
        <select
          aria-label="Filter by status"
          value={statusValue}
          onChange={(e) => onStatusChange(e.target.value)}
          className="px-3 py-1.5 bg-white dark:bg-[#173122] border border-[#cde0d3] dark:border-emerald-800/50 rounded-xl text-xs font-bold text-[#102418] dark:text-emerald-100 focus:outline-none focus:border-emerald-600 cursor-pointer shadow-2xs"
        >
          {statusOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      )}

      {extraSlot}
    </div>
  );
};
