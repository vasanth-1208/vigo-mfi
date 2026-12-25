/**
 * Builds a MongoDB RegExp matching canonical loan numbers (e.g. VIGO-PP-LN-26-VIGO-PP-CUST-0042,
 * ATH-PL-LN-106-ATH-PL-CUST-0347, or ...-2) whether the user searches in canonical form,
 * short form (LN-26-C0042 / LN-74-C0279-2), or partial form (C0042 / LN-26-C00 / 26 / 0042).
 */
export function buildLoanNumberSearchRegex(rawSearch: string): RegExp {
  const term = String(rawSearch || '').trim();
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns: string[] = [escapeRe(term)];

  // Short loan account format: "LN-26-C0042", "LN-74-C0279-2", "26-C0042", "LN-26-C00"
  const shortLoanMatch = term.match(/^(?:LN-)?(\d+)-C(\d*)(-[A-Z0-9]+)?$/i);
  if (shortLoanMatch) {
    const grp = shortLoanMatch[1];
    const custDigits = shortLoanMatch[2] || '';
    const suffix = shortLoanMatch[3] ? escapeRe(shortLoanMatch[3]) : '';
    if (custDigits) {
      if (custDigits.startsWith('0')) {
        patterns.push(`-LN-${grp}-.*CUST-${custDigits}${suffix}${suffix ? '$' : ''}`);
      } else {
        const unpadded = custDigits.replace(/^0+/, '') || '0';
        patterns.push(`-LN-${grp}-.*CUST-0*${unpadded}${suffix}(?:$|-)`);
      }
    } else {
      patterns.push(`-LN-${grp}-.*CUST-`);
    }
  }

  // Standalone customer shorthand token: "C0042", "C0279-2"
  const shortCustMatch = term.match(/^C(\d{2,})(-[A-Z0-9]+)?$/i);
  if (shortCustMatch) {
    const custDigits = shortCustMatch[1];
    const suffix = shortCustMatch[2] ? escapeRe(shortCustMatch[2]) : '';
    if (custDigits.startsWith('0')) {
      patterns.push(`CUST-${custDigits}${suffix}${suffix ? '$' : ''}`);
    } else {
      const unpadded = custDigits.replace(/^0+/, '') || '0';
      patterns.push(`CUST-0*${unpadded}${suffix}(?:$|-)`);
    }
  }

  return new RegExp(patterns.join('|'), 'i');
}

const CANONICAL_CUST_ID_RE = /^(?:(?:ATH|VIGO)-[A-Z0-9]+-)?CUST-(\d+)$/i;

/** Formats canonical customer IDs (e.g. VIGO-PP-CUST-0045 -> CUST-0045). */
export function formatShortCustomerId(customerId?: string | null): string {
  const raw = String(customerId || '').trim();
  if (!raw) return '';
  const m = raw.match(CANONICAL_CUST_ID_RE);
  return m ? `CUST-${m[1]}` : raw.toUpperCase();
}

/**
 * Builds a MongoDB RegExp matching Customer IDs across canonical form ("VIGO-PP-CUST-0045"),
 * short form ("CUST-0045", "CUST-45"), and C-shorthand ("C0045", "C45").
 */
export function buildCustomerIdSearchRegex(rawSearch: string): RegExp {
  const term = String(rawSearch || '').trim();
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns: string[] = [escapeRe(term)];

  const custMatch = term.match(/^(?:CUST-|C)(\d+)$/i);
  if (custMatch) {
    const digits = custMatch[1];
    if (digits.startsWith('0')) {
      patterns.push(`(?:^|-)CUST-${escapeRe(digits)}$`);
    } else {
      const unpadded = digits.replace(/^0+/, '') || '0';
      patterns.push(`(?:^|-)CUST-0*${unpadded}$`);
    }
  }

  return new RegExp(patterns.join('|'), 'i');
}

/**
 * Resolves a short ("CUST-0045") or canonical ("VIGO-PP-CUST-0045") custom Customer ID input
 * into canonical branch-prefixed format ("VIGO-PP-CUST-0045").
 */
export function resolveAndValidateCustomerIdInput(
  rawInput: unknown,
  branchPrefix = 'VIGO-PP-'
):
  | { ok: true; canonicalCustomerId: string }
  | { ok: false; errorStatus: number; errorMessage: string } {
  const clean = String(rawInput || '').trim().toUpperCase();
  const m = clean.match(CANONICAL_CUST_ID_RE);
  if (!m) {
    return {
      ok: false,
      errorStatus: 400,
      errorMessage: 'Invalid Customer ID format. Use short format CUST-0045 (CUST- followed by numbers).'
    };
  }
  const canonicalCustomerId = clean.startsWith('CUST-')
    ? `${branchPrefix.toUpperCase()}CUST-${m[1]}`
    : clean;
  return { ok: true, canonicalCustomerId };
}

const CANONICAL_LOAN_NUMBER_RE =
  /^(?:(?:ATH|VIGO)-[A-Z0-9]+-)?LN-(\d+)-(?:(?:ATH|VIGO)-[A-Z0-9]+-)?CUST-(\d+)((?:-[A-Z0-9]+)*)$/i;
const PREFIX_STRIP_LOAN_RE = /^(?:ATH|VIGO)-[A-Z0-9]+-(LN-\d+(?:-[A-Z0-9]+)*)$/i;

/** Formats canonical loan numbers (e.g. VIGO-PP-LN-26-VIGO-PP-CUST-0042 -> LN-26-C0042). */
export function formatShortLoanNumber(loanNumber?: string | null): string {
  const raw = String(loanNumber || '').trim();
  if (!raw) return '';
  const match = raw.match(CANONICAL_LOAN_NUMBER_RE);
  if (match) {
    return `LN-${match[1]}-C${match[2]}${(match[3] || '').toUpperCase()}`;
  }
  const stripped = raw.match(PREFIX_STRIP_LOAN_RE);
  if (stripped) {
    return stripped[1].toUpperCase();
  }
  return raw;
}

const SHORT_LOAN_INPUT_RE = /^LN-(\d+)-C(\d+)((?:-[A-Z0-9]+)*)$/i;

/**
 * Validates a short ("LN-26-C0042") or canonical ("VIGO-PP-LN-26-VIGO-PP-CUST-0042") loan account
 * input and resolves it to canonical DB storage format + detected customer code.
 */
export function resolveAndValidateLoanNumberInput(
  rawInput: unknown,
  existingLoanNumber?: string | null,
  defaultPrefix = 'VIGO-PP-'
):
  | { ok: true; canonicalLoanNumber: string; detectedCustId: string | null }
  | { ok: false; errorStatus: number; errorMessage: string } {
  const clean = String(rawInput || '').trim().toUpperCase();
  if (!clean) {
    return {
      ok: false,
      errorStatus: 400,
      errorMessage: 'Loan Account number cannot be empty.'
    };
  }

  const existingPrefixMatch = String(existingLoanNumber || '').trim().match(/^((?:ATH|VIGO)-[A-Z0-9]+-)/i);
  const resolvedPrefix = existingPrefixMatch ? existingPrefixMatch[1].toUpperCase() : defaultPrefix;

  const shortMatch = clean.match(SHORT_LOAN_INPUT_RE);
  if (shortMatch) {
    const grp = shortMatch[1];
    const custDigits = shortMatch[2];
    const suffix = (shortMatch[3] || '').toUpperCase();
    const custId = `${resolvedPrefix}CUST-${custDigits}`;
    return {
      ok: true,
      canonicalLoanNumber: `${resolvedPrefix}LN-${grp}-${custId}${suffix}`,
      detectedCustId: custId
    };
  }

  const canonMatch = clean.match(
    /^((?:ATH|VIGO)-[A-Z0-9]+-)LN-(\d+)-((?:ATH|VIGO)-[A-Z0-9]+-)CUST-(\d+)((?:-[A-Z0-9]+)*)$/i
  );
  if (canonMatch) {
    const custId = `${canonMatch[3].toUpperCase()}CUST-${canonMatch[4]}`;
    return {
      ok: true,
      canonicalLoanNumber: clean,
      detectedCustId: custId
    };
  }

  if (PREFIX_STRIP_LOAN_RE.test(clean) || /^LN-\d+(?:-[A-Z0-9]+)*$/i.test(clean)) {
    const canonical = PREFIX_STRIP_LOAN_RE.test(clean) ? clean : `${resolvedPrefix}${clean}`;
    return { ok: true, canonicalLoanNumber: canonical, detectedCustId: null };
  }

  return {
    ok: false,
    errorStatus: 400,
    errorMessage: 'Invalid Loan Account format. Use short format LN-26-C0042 (or LN-26-C0042-2).'
  };
}

const CANONICAL_GROUP_CODE_RE = /^(?:(?:ATH|VIGO)-[A-Z0-9]+-)?(?:GRP|BL)-0*([1-9]\d*)$/i;

/** Formats a numeric or canonical group code (e.g. 106 -> GRP-106). */
export function formatShortGroupCode(groupCode?: number | string | null): string {
  if (groupCode === null || groupCode === undefined) return '';
  const raw = String(groupCode).trim();
  if (!raw || raw === '-') return '';
  const canon = raw.match(/^(?:(?:ATH|VIGO)-[A-Z0-9]+-)?(?:GRP|BL)-0*(\d+)$/i);
  if (canon) {
    const n = parseInt(canon[1], 10);
    return Number.isFinite(n) && n > 0 ? `GRP-${n}` : '';
  }
  const pureDigits = raw.match(/^#?0*(\d+)$/);
  if (pureDigits) {
    const n = parseInt(pureDigits[1], 10);
    return Number.isFinite(n) && n > 0 ? `GRP-${n}` : '';
  }
  return raw.toUpperCase();
}

/** Parses search tokens like "106", "GRP-106", "GRP-095", "G106", "#106", "VIGO-PP-GRP-106" to groupCode integer. */
export function parseGroupCodeSearchNumber(rawSearch: string): number | null {
  const s = String(rawSearch || '').trim();
  if (!s) return null;
  const match = s.match(/^(?:(?:ATH|VIGO)-[A-Z0-9]+-)?(?:GRP-|BL-|GRP|G|#)?-?0*(\d+)$/i);
  if (!match) return null;
  const n = parseInt(match[1], 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Validates and resolves numeric (106), short ("GRP-106"), or canonical ("VIGO-PP-GRP-106")
 * groupCode inputs into a positive integer for MongoDB storage.
 */
export function resolveAndValidateGroupCodeInput(
  rawInput: unknown
): { ok: true; groupCode: number } | { ok: false; errorStatus: number; errorMessage: string } {
  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput) || rawInput <= 0) {
      return { ok: false, errorStatus: 400, errorMessage: 'Group code must be a positive number' };
    }
    return { ok: true, groupCode: Math.trunc(rawInput) };
  }
  const clean = String(rawInput ?? '').trim().toUpperCase();
  if (!clean) {
    return { ok: false, errorStatus: 400, errorMessage: 'Group code must be a positive number' };
  }
  if (/^\d+$/.test(clean)) {
    const num = parseInt(clean, 10);
    if (!Number.isFinite(num) || num <= 0) {
      return { ok: false, errorStatus: 400, errorMessage: 'Group code must be a positive number' };
    }
    return { ok: true, groupCode: num };
  }
  const m = clean.match(CANONICAL_GROUP_CODE_RE);
  if (!m) {
    return {
      ok: false,
      errorStatus: 400,
      errorMessage: 'Invalid Group Number format. Use short format GRP-106 (GRP- followed by positive numbers).'
    };
  }
  return { ok: true, groupCode: parseInt(m[1], 10) };
}
