import React from 'react';

interface StatCardProps {
  title: string;
  value: string | number;
  subtitle?: React.ReactNode;
  icon: React.ReactNode;
  trend?: string;
  color?: 'brand' | 'blue' | 'amber' | 'emerald' | 'rose' | 'slate' | 'gold';
}

export const StatCard: React.FC<StatCardProps> = ({
  title,
  value,
  subtitle,
  icon,
  trend,
  color = 'brand'
}) => {
  const valueStr = String(value ?? '');
  const valueSizeClass =
    valueStr.length >= 15
      ? 'text-lg sm:text-xl'
      : valueStr.length >= 12
        ? 'text-xl sm:text-[22px]'
        : 'text-2xl';

  const colorStyles = {
    brand: 'bg-[#edf5ef] text-[#1f6337] border-[#cde0d3] dark:bg-emerald-950/50 dark:text-[#ecc26a] dark:border-emerald-800/60 shadow-xs shadow-emerald-900/10',
    gold: 'bg-[#fcf5dc] text-[#8c6118] border-[#f1d483] dark:bg-amber-950/40 dark:text-[#ecc26a] dark:border-amber-800/60 shadow-xs shadow-amber-600/10',
    blue: 'bg-sky-50 text-sky-800 border-sky-200/80 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800/60',
    amber: 'bg-[#fcf5dc] text-[#8c6118] border-[#f1d483] dark:bg-amber-950/40 dark:text-[#ecc26a] dark:border-amber-800/60',
    emerald: 'bg-emerald-50 text-emerald-800 border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60',
    rose: 'bg-rose-50 text-rose-800 border-rose-200/80 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/60',
    slate: 'bg-[#eef6f0] text-[#164b29] border-[#cde0d3] dark:bg-[#173122] dark:text-emerald-200 dark:border-[#244733]'
  };

  return (
    <div className="glass-card p-4 sm:p-[18px] rounded-2xl min-w-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <p className="text-[11px] font-black uppercase tracking-wider text-stone-700 dark:text-stone-200 leading-tight min-w-0 flex-1">
          {title}
        </p>
        <div className={`p-2 rounded-xl border shrink-0 ${colorStyles[color]}`}>
          {icon}
        </div>
      </div>
      <p className={`${valueSizeClass} font-black text-stone-900 dark:text-white tracking-tight leading-tight tabular-nums break-words`}>
        {value}
      </p>
      {subtitle && (
        <div className="text-xs text-stone-600 dark:text-stone-300 mt-1.5 font-medium leading-snug break-words">
          {subtitle}
        </div>
      )}
      {trend && (
        <div className="mt-2.5 pt-2.5 border-t border-[#d9e8de] dark:border-[#244733] flex items-center text-xs text-stone-600 dark:text-stone-300 font-medium">
          <span>{trend}</span>
        </div>
      )}
    </div>
  );
};
