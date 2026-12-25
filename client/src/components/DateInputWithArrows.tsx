import React from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { getIstDateString } from '../utils/dateUtils';

export function shiftIsoDate(dateStr: string, deltaDays: number): string {
  const clean = String(dateStr || '').trim();
  const base = /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : getIstDateString();
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().split('T')[0];
}

export interface DateInputWithArrowsProps {
  value: string;
  onChange: (nextDate: string) => void;
  min?: string;
  max?: string;
  disabled?: boolean;
  required?: boolean;
  title?: string;
  ariaLabel?: string;
  tone?: 'light' | 'dark';
  compact?: boolean;
  className?: string;
  inputClassName?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  prefixLabel?: string;
}

export const DateInputWithArrows: React.FC<DateInputWithArrowsProps> = ({
  value,
  onChange,
  min,
  max,
  disabled = false,
  required = false,
  title,
  ariaLabel,
  tone = 'light',
  compact = true,
  className = '',
  inputClassName = '',
  inputRef,
  onBlur,
  onKeyDown,
  prefixLabel
}) => {
  const prevDate = shiftIsoDate(value, -1);
  const nextDate = shiftIsoDate(value, 1);
  const canPrev = !disabled && (!min || prevDate >= min);
  const canNext = !disabled && (!max || nextDate <= max);

  const isDark = tone === 'dark';
  const containerClass = isDark
    ? 'flex items-center justify-between bg-[#173122] border border-emerald-950/80 rounded-xl p-0.5'
    : `flex items-center justify-between bg-[#ffffff] dark:bg-[#112419] border border-[#cde0d3] dark:border-[#244733] ${compact ? 'rounded-xl p-0.5' : 'rounded-2xl p-1'} shadow-xs`;
  const btnClass = isDark
    ? 'p-1 text-emerald-300/80 hover:text-emerald-100 hover:bg-emerald-950/60 rounded-lg transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0'
    : `${compact ? 'p-1' : 'p-1.5'} text-stone-500 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100 hover:bg-[#edf5ef] dark:hover:bg-[#173122] rounded-lg transition cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0`;
  const iconClass = isDark ? 'w-3.5 h-3.5 text-amber-400 shrink-0' : 'w-3.5 h-3.5 text-[#1f6337] dark:text-[#ecc26a] shrink-0';
  const inputCls = isDark
    ? `flex-1 min-w-0 bg-transparent text-xs font-bold text-amber-100 focus:outline-none cursor-pointer ${inputClassName}`
    : `flex-1 min-w-0 bg-transparent text-xs font-bold text-stone-900 dark:text-stone-100 focus:outline-none cursor-pointer ${inputClassName}`;

  return (
    <div className={`${containerClass} ${className}`}>
      <button
        type="button"
        disabled={!canPrev}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onChange(prevDate)}
        className={btnClass}
        title="Previous day"
        aria-label="Previous day"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>
      <div className="flex items-center gap-1.5 px-1.5 flex-1 min-w-0">
        <Calendar className={iconClass} />
        {prefixLabel && (
          <span className="text-[10px] font-black uppercase text-stone-500 hidden sm:inline shrink-0">
            {prefixLabel}
          </span>
        )}
        <input
          ref={inputRef}
          type="date"
          value={value}
          min={min}
          max={max}
          disabled={disabled}
          required={required}
          title={title}
          aria-label={ariaLabel}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          className={inputCls}
        />
      </div>
      <button
        type="button"
        disabled={!canNext}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onChange(nextDate)}
        className={btnClass}
        title="Next day"
        aria-label="Next day"
      >
        <ChevronRight className="w-4 h-4" />
      </button>
    </div>
  );
};
