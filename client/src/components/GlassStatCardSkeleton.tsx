import React from 'react';

export type StatCardSkeletonVariant = 'dashboard' | 'metric' | 'compact' | 'horizontal' | 'strip';

interface GlassStatCardSkeletonProps {
  count?: number;
  variant?: StatCardSkeletonVariant;
  className?: string;
}

export const GlassStatCardSkeleton: React.FC<GlassStatCardSkeletonProps> = ({
  count = 1,
  variant = 'dashboard',
  className
}) => (
  <>
    {[...Array(count)].map((_, i) => {
      if (variant === 'strip') {
        return (
          <div
            key={`glass-skel-${i}`}
            className={`glass-skeleton p-3.5 rounded-2xl relative overflow-hidden flex items-center gap-3 ${className || ''}`}
          >
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 dark:bg-[#ecc26a]/15 border border-emerald-500/20 dark:border-[#ecc26a]/30 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="h-[15px] flex items-center">
                <div className="h-2.5 w-24 max-w-full bg-stone-200/80 dark:bg-stone-800 rounded" />
              </div>
              <div className="h-5 mt-0.5 flex items-center">
                <div className="h-3.5 w-28 max-w-full bg-stone-300/80 dark:bg-stone-700 rounded-md" />
              </div>
              <div className="h-[15px] flex items-center">
                <div className="h-2.5 w-24 max-w-full bg-stone-200/60 dark:bg-stone-800/80 rounded" />
              </div>
            </div>
          </div>
        );
      }

      if (variant === 'compact') {
        return (
          <div
            key={`glass-skel-${i}`}
            className={`glass-skeleton p-3.5 rounded-2xl relative overflow-hidden ${className || ''}`}
          >
            <div className="h-[15px] flex items-center">
              <div className="h-2.5 w-20 max-w-full bg-stone-200/80 dark:bg-stone-800 rounded" />
            </div>
            <div className="h-7 mt-1 flex items-center">
              <div className="h-5 w-24 max-w-full bg-stone-300/80 dark:bg-stone-700 rounded-lg" />
            </div>
            <div className="h-[15px] mt-0.5 flex items-center">
              <div className="h-2.5 w-24 max-w-full bg-stone-200/60 dark:bg-stone-800/80 rounded" />
            </div>
          </div>
        );
      }

      if (variant === 'metric') {
        return (
          <div
            key={`glass-skel-${i}`}
            className={`glass-skeleton p-4 rounded-2xl relative overflow-hidden flex flex-col justify-center ${className || ''}`}
          >
            <div className="h-[15px] flex items-center">
              <div className="h-2.5 w-24 max-w-full bg-stone-200/80 dark:bg-stone-800 rounded" />
            </div>
            <div className="h-7 mt-1 flex items-center">
              <div className="h-5 w-28 max-w-full bg-stone-300/80 dark:bg-stone-700 rounded-lg" />
            </div>
            <div className="h-[15px] mt-0.5 flex items-center">
              <div className="h-2.5 w-28 max-w-full bg-stone-200/60 dark:bg-stone-800/80 rounded" />
            </div>
          </div>
        );
      }

      if (variant === 'horizontal') {
        return (
          <div
            key={`glass-skel-${i}`}
            className={`glass-skeleton p-4 rounded-2xl relative overflow-hidden flex items-center gap-3 ${className || ''}`}
          >
            <div className="w-10 h-10 rounded-xl bg-emerald-500/10 dark:bg-[#ecc26a]/15 border border-emerald-500/20 dark:border-[#ecc26a]/30 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="h-[15px] flex items-center">
                <div className="h-2.5 w-20 max-w-full bg-stone-200/80 dark:bg-stone-800 rounded" />
              </div>
              <div className="h-7 mt-0.5 flex items-center">
                <div className="h-5 w-24 max-w-full bg-stone-300/80 dark:bg-stone-700 rounded-lg" />
              </div>
              <div className="h-[15px] mt-0.5 flex items-center">
                <div className="h-2.5 w-28 max-w-full bg-stone-200/60 dark:bg-stone-800/80 rounded" />
              </div>
            </div>
          </div>
        );
      }

      return (
        <div
          key={`glass-skel-${i}`}
          className={`glass-skeleton p-5 rounded-2xl relative overflow-hidden ${className || ''}`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="h-4 mb-1 flex items-center">
                <div className="h-3 w-28 max-w-full bg-stone-200/80 dark:bg-stone-800 rounded" />
              </div>
              <div className="h-8 flex items-center">
                <div className="h-6 w-32 max-w-full bg-stone-300/80 dark:bg-stone-700 rounded-lg" />
              </div>
              <div className="h-4 mt-1 flex items-center">
                <div className="h-3 w-24 max-w-full bg-stone-200/60 dark:bg-stone-800/80 rounded" />
              </div>
            </div>
            <div className="w-[42px] h-[42px] rounded-xl bg-emerald-500/10 dark:bg-[#ecc26a]/15 border border-emerald-500/20 dark:border-[#ecc26a]/30 shrink-0" />
          </div>
        </div>
      );
    })}
  </>
);
