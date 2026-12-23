export const PHONE_10_REGEX = /^\d{10}$/;

export interface PhoneValidationOptions {
  fieldLabel?: string;
  required?: boolean;
  existingValue?: unknown;
}

/**
 * Validates that any entered/changed phone number is strictly 10 numeric digits.
 * Preserves an untouched legacy non-10-digit value only when editing unrelated fields
 * on an existing document (`existingValue` supplied and value unchanged).
 */
export function validatePhone10(
  raw: unknown,
  opts: PhoneValidationOptions = {}
): { ok: true; value: string } | { ok: false; message: string } {
  const label = opts.fieldLabel || 'Phone number';
  const trimmed = String(raw ?? '').trim();

  if (!trimmed) {
    if (opts.required) {
      return { ok: false, message: `${label} is required and must be exactly 10 numeric digits.` };
    }
    return { ok: true, value: '' };
  }

  if (PHONE_10_REGEX.test(trimmed)) {
    return { ok: true, value: trimmed };
  }

  if (opts.existingValue !== undefined && trimmed === String(opts.existingValue ?? '').trim()) {
    return { ok: true, value: trimmed };
  }

  return { ok: false, message: `${label} must be exactly 10 numeric digits.` };
}

export const AADHAAR_12_REGEX = /^\d{12}$/;
export const SMART_CARD_12_REGEX = /^[A-Z0-9]{12}$/;
export const PAN_10_REGEX = /^[A-Z0-9]{10}$/;

export interface KycValidationOptions {
  fieldLabel?: string;
  required?: boolean;
  existingValue?: unknown;
}

function validateKycPattern(
  raw: unknown,
  regex: RegExp,
  defaultLabel: string,
  lengthHint: string,
  opts: KycValidationOptions = {}
): { ok: true; value: string } | { ok: false; message: string } {
  const label = opts.fieldLabel || defaultLabel;
  const normalized = String(raw ?? '').replace(/[\s-]/g, '').trim().toUpperCase();
  if (!normalized) {
    if (opts.required) {
      return { ok: false, message: `${label} is required and must be ${lengthHint}.` };
    }
    return { ok: true, value: '' };
  }
  if (regex.test(normalized)) {
    return { ok: true, value: normalized };
  }
  if (!opts.required && opts.existingValue !== undefined) {
    const existingNorm = String(opts.existingValue ?? '').replace(/[\s-]/g, '').trim().toUpperCase();
    if (normalized === existingNorm) {
      return { ok: true, value: String(raw ?? '').trim().toUpperCase() };
    }
  }
  return { ok: false, message: `${label} must be ${lengthHint}.` };
}

export function validateAadhaar12(raw: unknown, opts: KycValidationOptions = {}) {
  return validateKycPattern(raw, AADHAAR_12_REGEX, 'Aadhaar Number', 'exactly 12 numeric digits', opts);
}

export function validateSmartCard12(raw: unknown, opts: KycValidationOptions = {}) {
  return validateKycPattern(raw, SMART_CARD_12_REGEX, 'Smart Card Number', 'exactly 12 characters', opts);
}

export function validatePan10(raw: unknown, opts: KycValidationOptions = {}) {
  return validateKycPattern(raw, PAN_10_REGEX, 'PAN Card Number', 'exactly 10 characters', opts);
}

export type GuardianRelation = 'W/O' | 'D/O' | 'S/O' | 'C/O' | '';

export function normalizeGuardianRelation(raw: unknown): GuardianRelation {
  const s = String(raw ?? '').trim().toUpperCase().replace(/[.,\s]+/g, '');
  if (!s) return '';
  if (s === 'W/O' || s === 'WO' || s === 'WIFE' || s === 'HUSBAND' || s === 'SPOUSE') return 'W/O';
  if (s === 'D/O' || s === 'DO' || s === 'DAUGHTER' || s === 'FATHER') return 'D/O';
  if (s === 'S/O' || s === 'SO' || s === 'SON') return 'S/O';
  if (s === 'C/O' || s === 'CO' || s === 'CARE' || s === 'GUARDIAN' || s === 'OTHER') return 'C/O';
  return '';
}

