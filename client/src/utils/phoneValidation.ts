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

export const AADHAAR_12_REGEX = /^\d{12}$/;
export const SMART_CARD_12_REGEX = /^[A-Z0-9]{12}$/;
export const PAN_10_REGEX = /^[A-Z0-9]{10}$/;
export const VOTER_EPIC_REGEX = /^[A-Z]{3}\d{7}$/;
export const VOTER_LEGACY_SLASH_REGEX = /^[A-Z]{2,3}\/\d{1,3}\/\d{1,4}\/\d{5,8}$/;
export const BRANCH_CODE_REGEX = /^[A-Z0-9_-]{2,12}$/;

/** Strips non-numeric characters and caps Aadhaar at 12 digits. */
export function sanitizeAadhaarInput(raw: string): string {
  return String(raw || '').replace(/\D/g, '').slice(0, 12);
}

/** Strips spaces/symbols, uppercases, and caps Smart Card at 12 alphanumeric characters. */
export function sanitizeSmartCardInput(raw: string): string {
  return String(raw || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 12);
}

/** Strips spaces/symbols, uppercases, and caps PAN at 10 alphanumeric characters. */
export function sanitizePanInput(raw: string): string {
  return String(raw || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 10);
}

interface ClientKycValidationOptions {
  required?: boolean;
  fieldLabel?: string;
  untouchedLegacyValue?: string | null;
}

function validateFixedKycField(
  cleaned: string,
  regex: RegExp,
  errorMsg: string,
  required: boolean,
  untouchedLegacyValue?: string
): string | null {
  if (!cleaned) return required ? errorMsg : null;
  if (regex.test(cleaned)) return null;
  if (!required && untouchedLegacyValue !== undefined && cleaned === untouchedLegacyValue) {
    return null;
  }
  return errorMsg;
}

export function validateAadhaar12(raw?: string | null, opts: ClientKycValidationOptions = {}): string | null {
  const cleaned = String(raw ?? '').replace(/[\s-]/g, '').trim();
  const legacyCleaned =
    opts.untouchedLegacyValue !== undefined
      ? String(opts.untouchedLegacyValue ?? '').replace(/[\s-]/g, '').trim()
      : undefined;
  const label = opts.fieldLabel || 'Aadhaar Number';
  return validateFixedKycField(
    cleaned,
    AADHAAR_12_REGEX,
    `${label} must be exactly 12 digits.`,
    Boolean(opts.required),
    legacyCleaned
  );
}

export function validateSmartCard12(raw?: string | null, opts: ClientKycValidationOptions = {}): string | null {
  const cleaned = String(raw ?? '').replace(/[\s-]/g, '').trim().toUpperCase();
  const legacyCleaned =
    opts.untouchedLegacyValue !== undefined
      ? String(opts.untouchedLegacyValue ?? '').replace(/[\s-]/g, '').trim().toUpperCase()
      : undefined;
  const label = opts.fieldLabel || 'Smart Card Number';
  return validateFixedKycField(
    cleaned,
    SMART_CARD_12_REGEX,
    `${label} must be exactly 12 characters.`,
    Boolean(opts.required),
    legacyCleaned
  );
}

export function validatePan10(raw?: string | null, opts: ClientKycValidationOptions = {}): string | null {
  const cleaned = String(raw ?? '').replace(/[\s-]/g, '').trim().toUpperCase();
  const legacyCleaned =
    opts.untouchedLegacyValue !== undefined
      ? String(opts.untouchedLegacyValue ?? '').replace(/[\s-]/g, '').trim().toUpperCase()
      : undefined;
  const label = opts.fieldLabel || 'PAN Card Number';
  return validateFixedKycField(
    cleaned,
    PAN_10_REGEX,
    `${label} must be exactly 10 characters.`,
    Boolean(opts.required),
    legacyCleaned
  );
}

/** Validates Voter ID: rejects whitespace-only/garbage values while supporting 10-char EPIC (ABC1234567), legacy slash format (TN/12/084/102948), and short register Voter IDs. */
export function validateVoterId(raw?: string | null, opts: ClientKycValidationOptions = {}): string | null {
  const cleaned = String(raw ?? '').trim().toUpperCase();
  const legacyCleaned =
    opts.untouchedLegacyValue !== undefined
      ? String(opts.untouchedLegacyValue ?? '').trim().toUpperCase()
      : undefined;
  const label = opts.fieldLabel || 'Voter ID Number';
  if (!cleaned) return opts.required ? `${label} is required.` : null;
  if (!opts.required && legacyCleaned !== undefined && cleaned === legacyCleaned) return null;
  const compact = cleaned.replace(/\s+/g, '');
  const alnumCount = compact.replace(/[^A-Z0-9]/g, '').length;
  if (
    VOTER_EPIC_REGEX.test(compact) ||
    VOTER_LEGACY_SLASH_REGEX.test(compact) ||
    (/^[A-Z0-9/-]{3,24}$/.test(compact) && alnumCount >= 3 && /[A-Z0-9]/.test(compact))
  ) {
    return null;
  }
  return `${label} must be a valid Voter ID (e.g. ABC1234567 or TN/12/084/102948).`;
}

export function validateBranchCode(raw?: string | null): string | null {
  const cleaned = String(raw ?? '').trim().toUpperCase();
  if (!cleaned) return 'Branch code is required.';
  if (!BRANCH_CODE_REGEX.test(cleaned)) {
    return 'Branch code must be 2–12 letters, numbers, "-" or "_" with no spaces.';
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

