export const PHONE_10_REGEX = /^\d{10}$/;

/** Strips non-numeric characters and caps input at 10 digits. */
export function sanitizePhoneInput(raw: string): string {
  return String(raw || '').replace(/\D/g, '').slice(0, 10);
}

/** Returns true if empty or exactly 10 numeric digits (or matches untouched legacy initial value). */
export function validateOptionalPhone10(
  raw?: string | null,
  fieldLabel = 'Phone number',
  untouchedLegacyValue?: string | null
): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  if (PHONE_10_REGEX.test(trimmed)) return null;
  if (untouchedLegacyValue !== undefined && trimmed === String(untouchedLegacyValue ?? '').trim()) {
    return null;
  }
  return `${fieldLabel} must be exactly 10 numeric digits.`;
}

/** Returns null when valid exact 10-digit numeric string, otherwise an error message. */
export function validateRequiredPhone10(raw?: string | null, fieldLabel = 'Phone number'): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!PHONE_10_REGEX.test(trimmed)) {
    return `${fieldLabel} must be exactly 10 numeric digits.`;
  }
  return null;
}

export const GUARDIAN_RELATIONS = ['W/O', 'D/O', 'S/O', 'C/O'] as const;
export type GuardianRelation = '' | 'W/O' | 'D/O' | 'S/O' | 'C/O';

export function formatGuardianDisplay(name?: string | null, relation?: string | null): string {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) return '';
  if (/^(W|D|S|C)\s*\/\s*O\b/i.test(cleanName)) return cleanName;
  const cleanRel = String(relation ?? '').trim().toUpperCase();
  if (cleanRel === 'W/O' || cleanRel === 'D/O' || cleanRel === 'S/O' || cleanRel === 'C/O') {
    return `${cleanRel}, ${cleanName}`;
  }
  return cleanName;
}

