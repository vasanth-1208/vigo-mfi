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
    <div className="glass-card p-5 rounded-2xl">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-black uppercase tracking-wider text-stone-700 dark:text-stone-200 mb-1">{title}</p>
          <p className="text-2xl font-black text-stone-900 dark:text-white tracking-tight">{value}</p>
          {subtitle && <p className="text-xs text-stone-500 dark:text-stone-400 mt-1 font-medium">{subtitle}</p>}
        </div>
        <div className={`p-2.5 rounded-xl border shrink-0 ${colorStyles[color]}`}>
          {icon}
        </div>
      </div>
      {trend && (
        <div className="mt-3 pt-3 border-t border-[#d9e8de] dark:border-[#244733] flex items-center text-xs text-stone-500 dark:text-stone-400 font-medium">
          <span>{trend}</span>
        </div>
      )}
    </div>
  );
};
