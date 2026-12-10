import React from 'react';

interface GlassTableSkeletonProps {
  columns: number;
  rows?: number;
  density?: 'compact' | 'default' | 'relaxed';
  hasLeadingCheckbox?: boolean;
  hasActionColumn?: boolean;
}

export const GlassTableSkeleton: React.FC<GlassTableSkeletonProps> = ({
  columns,
  rows = 6,
  density = 'default',
  hasLeadingCheckbox = false,
  hasActionColumn = true
}) => {
  const cellPad =
    density === 'compact'
      ? 'px-2 py-2.5'
      : density === 'relaxed'
      ? 'px-4 py-3.5'
      : 'px-4 py-3';

  return (
    <>
      {Array.from({ length: rows }).map((_, rowIdx) => (
        <tr key={`glass-tbl-row-${rowIdx}`} className="border-b border-[#dcebe0]/60 dark:border-[#244733]/50">
          {Array.from({ length: columns }).map((_, colIdx) => {
            const isFirst = colIdx === 0;
            const isLast = colIdx === columns - 1;

            if (hasLeadingCheckbox && isFirst) {
              return (
                <td key={`glass-tbl-cell-${rowIdx}-${colIdx}`} className="px-2 py-2.5 w-8 text-center">
                  <div className="glass-skeleton h-4 w-4 rounded mx-auto" />
                </td>
              );
            }

            let barClass = 'h-3.5 w-20 max-w-full';
            if (density === 'compact') {
              if (isLast) {
                barClass = hasActionColumn ? 'h-5 w-16 max-w-full ml-auto' : 'h-3.5 w-12 max-w-full ml-auto';
              } else if (isFirst || (hasLeadingCheckbox && colIdx === 1)) {
                barClass = 'h-3.5 w-20 max-w-full';
              } else if (colIdx % 3 === 0) {
                barClass = 'h-3.5 w-16 max-w-full';
              } else {
                barClass = 'h-3.5 w-12 max-w-full';
              }
            } else {
              if (isLast) {
                barClass = hasActionColumn ? 'h-6 w-16 max-w-full ml-auto' : 'h-3.5 w-14 max-w-full ml-auto';
              } else if (isFirst || (hasLeadingCheckbox && colIdx === 1)) {
                barClass = 'h-4 w-24 max-w-full';
              } else if (colIdx % 3 === 0) {
                barClass = 'h-3.5 w-20 max-w-full';
              } else {
                barClass = 'h-3.5 w-14 max-w-full';
              }
            }

            return (
              <td key={`glass-tbl-cell-${rowIdx}-${colIdx}`} className={cellPad}>
                <div className={`glass-skeleton rounded-md ${barClass}`} />
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
};
