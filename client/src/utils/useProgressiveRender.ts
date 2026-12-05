import { useEffect, useState } from 'react';

/**
 * Incrementally reveals large lists across animation frames so mobile route
 * transitions paint immediately without blocking the main thread on initial mount.
 */
export function useProgressiveRender(
  totalCount: number,
  initialBatch = 25,
  chunkSize = 50,
  immediate = false
): number {
  const [visibleCount, setVisibleCount] = useState<number>(initialBatch);

  useEffect(() => {
    setVisibleCount(initialBatch);
  }, [totalCount, initialBatch]);

  useEffect(() => {
    if (immediate || totalCount <= initialBatch || visibleCount >= totalCount) return;

    const rafId = window.requestAnimationFrame(() => {
      setVisibleCount((prev) => Math.min(totalCount, Math.max(initialBatch, prev) + chunkSize));
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [visibleCount, totalCount, initialBatch, chunkSize, immediate]);

  if (immediate || totalCount <= initialBatch) return totalCount;
  return Math.min(totalCount, Math.max(initialBatch, visibleCount));
}
