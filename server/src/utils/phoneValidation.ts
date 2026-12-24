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
export const VOTER_EPIC_REGEX = /^[A-Z]{3}\d{7}$/;
export const VOTER_LEGACY_SLASH_REGEX = /^[A-Z]{2,3}\/\d{1,3}\/\d{1,4}\/\d{5,8}$/;
export const BRANCH_CODE_REGEX = /^[A-Z0-9_-]{2,12}$/;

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

export function validateVoterId(
  raw: unknown,
  opts: KycValidationOptions = {}
): { ok: true; value: string } | { ok: false; message: string } {
  const label = opts.fieldLabel || 'Voter ID Number';
  const cleaned = String(raw ?? '').trim().toUpperCase();
  if (!cleaned) {
    if (opts.required) {
      return { ok: false, message: `${label} is required.` };
    }
    return { ok: true, value: '' };
  }
  const compact = cleaned.replace(/\s+/g, '');
  const alnumCount = compact.replace(/[^A-Z0-9]/g, '').length;
  if (
    VOTER_EPIC_REGEX.test(compact) ||
    VOTER_LEGACY_SLASH_REGEX.test(compact) ||
    (/^[A-Z0-9/-]{3,24}$/.test(compact) && alnumCount >= 3 && /[A-Z0-9]/.test(compact))
  ) {
    return { ok: true, value: compact };
  }
  if (!opts.required && opts.existingValue !== undefined) {
    const existingCleaned = String(opts.existingValue ?? '').trim().toUpperCase();
    if (cleaned === existingCleaned) {
      return { ok: true, value: existingCleaned };
    }
  }
  return { ok: false, message: `${label} must be a valid Voter ID (e.g. ABC1234567 or TN/12/084/102948).` };
}

export function validateBranchCode(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  const cleaned = String(raw ?? '').trim().toUpperCase();
  if (!cleaned) {
    return { ok: false, message: 'Branch code is required.' };
  }
  if (!BRANCH_CODE_REGEX.test(cleaned)) {
    return { ok: false, message: 'Branch code must be 2–12 uppercase letters, numbers, "-" or "_" with no spaces.' };
  }
  return { ok: true, value: cleaned };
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

