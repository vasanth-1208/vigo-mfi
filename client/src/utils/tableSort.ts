import { useMemo, useState } from 'react';

export type SortDirection = 'asc' | 'desc';

export interface SortState<K extends string = string> {
  key: K;
  dir: SortDirection;
}

const isMissingSortValue = (v: unknown): boolean =>
  v === null || v === undefined || v === '' || v === '-';

const toComparableValue = (val: unknown): number | string => {
  if (val instanceof Date) {
    return val.getTime();
  }
  if (typeof val === 'number') {
    return isNaN(val) ? 0 : val;
  }
  if (typeof val === 'boolean') {
    return val ? 1 : 0;
  }
  const str = String(val).trim();
  // Recognise ISO timestamps (e.g. 2026-11-28 or 2026-11-28T...)
  if (/^\d{4}-\d{2}-\d{2}(T.*)?$/.test(str)) {
    const ts = Date.parse(str);
    if (!isNaN(ts)) return ts;
  }
  return str.toLowerCase();
};

/**
 * Compares arbitrary table cell values (numbers, dates, booleans, natural alphanumeric strings)
 * while consistently placing empty/placeholder values last.
 */
export function compareSortValues(a: unknown, b: unknown, dir: SortDirection = 'asc'): number {
  const aEmpty = isMissingSortValue(a);
  const bEmpty = isMissingSortValue(b);
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;

  const va = toComparableValue(a);
  const vb = toComparableValue(b);

  let cmp = 0;
  if (typeof va === 'number' && typeof vb === 'number') {
    cmp = va - vb;
  } else {
    cmp = String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' });
  }

  return dir === 'asc' ? cmp : -cmp;
}

/**
 * Returns a shallow-sorted copy of rows using an accessor map without mutating the source array.
 */
export function sortRowsByKey<T, K extends string>(
  rows: readonly T[],
  sortState: SortState<K> | null,
  accessors: Record<K, (row: T) => unknown>
): T[] {
  if (!sortState || !rows || rows.length <= 1) return [...(rows || [])];
  const accessor = accessors[sortState.key];
  if (!accessor) return [...rows];
  return [...rows].sort((a, b) => compareSortValues(accessor(a), accessor(b), sortState.dir));
}

/**
 * Lightweight hook managing clickable column sort state and memoized sorted rows.
 */
export function useTableSort<T, K extends string = string>(
  rows: readonly T[],
  accessors: Record<K, (row: T) => unknown>,
  initialSort: SortState<K> | null = null
) {
  const [sortState, setSortState] = useState<SortState<K> | null>(initialSort);

  const toggleSort = (key: K, defaultDir: SortDirection = 'asc') => {
    setSortState((prev) => {
      if (prev && prev.key === key) {
        return { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
      }
      return { key, dir: defaultDir };
    });
  };

  const sortedRows = useMemo(
    () => sortRowsByKey(rows, sortState, accessors),
    [rows, sortState, accessors]
  );

  return { sortState, setSortState, toggleSort, sortedRows };
}
