import React from 'react';

/**
 * Formats a numeric state value for controlled `<input type="number">` fields so
 * zero/empty values show the placeholder instead of trapping a leading "0" (e.g. "034").
 */
export function numInputValue(val: number | string | null | undefined): string | number {
  if (val === null || val === undefined || val === '' || val === 0 || val === '0') {
    return '';
  }
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isNaN(n) ? '' : val;
}

/**
 * Strips leading zeros before integer digits from a numeric `<input>` DOM value
 * and returns a parsed number (`0` when cleared).
 */
export function parseNumInput(
  e: React.ChangeEvent<HTMLInputElement>,
  mode: 'float' | 'int' = 'float',
  fallback = 0
): number {
  const raw = e.target.value;
  if (raw === '') return fallback;
  const cleaned = raw.replace(/^0+(?=\d)/, '');
  if (cleaned !== raw) {
    e.target.value = cleaned;
  }
  const parsed = mode === 'int' ? parseInt(cleaned, 10) : parseFloat(cleaned);
  return Number.isNaN(parsed) ? fallback : parsed;
}
