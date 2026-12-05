import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import type { SortDirection, SortState } from '../utils/tableSort';

interface SortableThProps<K extends string = string> extends React.ThHTMLAttributes<HTMLTableCellElement> {
  label: React.ReactNode;
  sortKey: K;
  sortState: SortState<K> | null;
  onSort: (key: K, defaultDir?: SortDirection) => void;
  align?: 'left' | 'center' | 'right';
  defaultDir?: SortDirection;
  iconClassName?: string;
}

/**
 * Clickable table header cell with clear ascending/descending/idle sort indicator.
 */
export function SortableTh<K extends string = string>({
  label,
  sortKey,
  sortState,
  onSort,
  align = 'left',
  defaultDir = 'asc',
  className = '',
  iconClassName = '',
  ...rest
}: SortableThProps<K>) {
  const isActive = sortState?.key === sortKey;
  const dir = isActive ? sortState.dir : null;

  const justifyClass =
    align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start';
  const textAlignClass =
    align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : '';

  return (
    <th
      {...rest}
      onClick={(e) => {
        rest.onClick?.(e);
        onSort(sortKey, defaultDir);
      }}
      title={rest.title || `Click to sort by ${typeof label === 'string' ? label : sortKey}`}
      className={`px-4 py-3 cursor-pointer select-none transition hover:bg-black/5 dark:hover:bg-white/5 ${textAlignClass} ${className}`}
    >
      <div className={`inline-flex items-center gap-1 w-full ${justifyClass}`}>
        <span>{label}</span>
        {isActive ? (
          dir === 'asc' ? (
            <ArrowUp className={`w-3 h-3 text-[#1f6337] dark:text-[#ecc26a] shrink-0 ${iconClassName}`} />
          ) : (
            <ArrowDown className={`w-3 h-3 text-[#1f6337] dark:text-[#ecc26a] shrink-0 ${iconClassName}`} />
          )
        ) : (
          <ArrowUpDown className={`w-3 h-3 opacity-35 hover:opacity-100 shrink-0 ${iconClassName}`} />
        )}
      </div>
    </th>
  );
}
