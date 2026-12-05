import React from 'react';

export const GlassStatCardSkeleton: React.FC<{ count?: number; className?: string }> = ({ count = 1, className }) => (
  <>
    {[...Array(count)].map((_, i) => (
      <div 
        key={`glass-skel-${i}`} 
        className={`glass-skeleton p-4 sm:p-5 rounded-2xl relative overflow-hidden ${className || ''}`}
      >
        <div className="flex items-center justify-between mb-3">
          <div className="h-3 w-28 bg-stone-200/80 dark:bg-stone-800 rounded-md" />
          <div className="w-8 h-8 rounded-xl bg-emerald-500/10 dark:bg-[#ecc26a]/15 border border-emerald-500/20 dark:border-[#ecc26a]/30" />
        </div>
        <div className="h-7 w-36 bg-stone-300/80 dark:bg-stone-700 rounded-lg mb-2" />
        <div className="h-3 w-24 bg-stone-200/60 dark:bg-stone-800/80 rounded-md" />
      </div>
    ))}
  </>
);
