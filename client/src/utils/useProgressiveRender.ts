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
  const scopeKey = `${totalCount}:${initialBatch}`;
  const [state, setState] = useState<{ key: string; count: number }>({
    key: scopeKey,
    count: initialBatch
  });

  const visibleCount = state.key === scopeKey ? state.count : initialBatch;

  useEffect(() => {
    if (immediate || totalCount <= initialBatch || visibleCount >= totalCount) return;

    const rafId = window.requestAnimationFrame(() => {
      setState((prev) => {
        const base = prev.key === scopeKey ? prev.count : initialBatch;
        return {
          key: scopeKey,
          count: Math.min(totalCount, Math.max(initialBatch, base) + chunkSize)
        };
      });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [visibleCount, totalCount, initialBatch, chunkSize, immediate, scopeKey]);

  if (immediate || totalCount <= initialBatch) return totalCount;
  return Math.min(totalCount, Math.max(initialBatch, visibleCount));
}
