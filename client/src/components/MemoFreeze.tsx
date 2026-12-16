import React from 'react';

interface MemoFreezeProps {
  frozen: boolean;
  version: unknown;
  children: React.ReactNode;
}

/**
 * Skips re-rendering heavy background tables/lists while an overlay modal is open,
 * unless `version` changes (e.g. a background refetch or mutation update finishes).
 */
export const MemoFreeze: React.FC<MemoFreezeProps> = React.memo(
  ({ children }) => <>{children}</>,
  (prev, next) => prev.frozen && next.frozen && prev.version === next.version
);
