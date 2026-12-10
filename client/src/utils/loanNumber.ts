const CANONICAL_LOAN_NUMBER_RE =
  /^(?:(?:ATH|VIGO)-[A-Z0-9]+-)?LN-(\d+)-(?:(?:ATH|VIGO)-[A-Z0-9]+-)?CUST-(\d+)((?:-[A-Z0-9]+)*)$/i;

const EMBEDDED_CANONICAL_LOAN_RE =
  /(?:ATH|VIGO)-[A-Z0-9]+-LN-(\d+)-(?:ATH|VIGO)-[A-Z0-9]+-CUST-(\d+)((?:-[A-Z0-9]+)*)/gi;

const PREFIX_STRIP_LOAN_RE = /^(?:ATH|VIGO)-[A-Z0-9]+-(LN-\d+(?:-[A-Z0-9]+)*)$/i;

export function isCanonicalLoanNumber(loanNumber?: string | null): boolean {
  const raw = String(loanNumber || '').trim();
  if (!raw) return false;
  return CANONICAL_LOAN_NUMBER_RE.test(raw) || PREFIX_STRIP_LOAN_RE.test(raw);
}

/**
 * Formats canonical loan account numbers (e.g. "VIGO-PP-LN-26-VIGO-PP-CUST-0042") into compact
 * display format ("LN-26-C0042"), preserving any suffix ("-2", "-C2").
 */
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

/**
 * Formats a voucher/reference string ONLY if it is a loan account number;
 * preserves PTS-, PTR-, RCP-, EXP-, VCH- vouchers untouched.
 */
export function formatLoanVoucherDisplay(value?: string | null): string {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return isCanonicalLoanNumber(raw) ? formatShortLoanNumber(raw) : raw;
}

/** Replaces embedded canonical loan numbers inside text descriptions with short display format. */
export function formatLoanNumbersInText(text?: string | null): string {
  const raw = String(text || '');
  if (!raw) return '';
  return raw.replace(
    EMBEDDED_CANONICAL_LOAN_RE,
    (_full, grp: string, cust: string, suffix: string) => `LN-${grp}-C${cust}${(suffix || '').toUpperCase()}`
  );
}

/**
 * Dual-search matcher for client filters: matches full canonical IDs ("VIGO-PP-LN-26-VIGO-PP-CUST-0042"),
 * short display IDs ("LN-26-C0042"), and partial tokens ("26", "0042", "C0042").
 */
export function matchesLoanNumberSearch(loanNumber: string | undefined | null, query: string): boolean {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const raw = String(loanNumber || '').toLowerCase();
  if (!raw) return false;
  if (raw.includes(q)) return true;
  const short = formatShortLoanNumber(loanNumber).toLowerCase();
  if (short.includes(q)) return true;

  const shortMatch = q.match(/^(?:ln-)?(\d+)-c(\d+)(-[a-z0-9]+)?$/i);
  if (shortMatch) {
    const unpadded = shortMatch[2].replace(/^0+/, '') || '0';
    const suf = shortMatch[3] || '';
    const normShort = short.replace(/-c0+(\d+)/i, '-c$1');
    return normShort.includes(`ln-${shortMatch[1]}-c${unpadded}${suf}`);
  }
  return false;
}

export function formatProductTierName(
  productType?: string,
  principal?: number,
  tenureWeeks?: number,
  dbTiers?: Array<{ code: string; name: string; principal: number; tenureWeeks: number; interestAmount?: number }>,
  interestAmount?: number
): string {
  const normCode = (productType || '').trim().toUpperCase();
  if (dbTiers && dbTiers.length > 0) {
    const byCode = normCode && normCode !== 'CUSTOM'
      ? dbTiers.find(t => (t.code || '').trim().toUpperCase() === normCode)
      : undefined;
    if (byCode) return byCode.name;
    if (principal && tenureWeeks) {
      const candidates = dbTiers.filter(t => t.principal === principal && t.tenureWeeks === tenureWeeks);
      const exactInterest = interestAmount !== undefined
        ? candidates.find(t => t.interestAmount === interestAmount)
        : undefined;
      if (exactInterest) return exactInterest.name;
      if (candidates.length === 1) return candidates[0].name;
    }
  }
  if (normCode && normCode !== 'CUSTOM') {
    return normCode.replace(/_/g, ' ');
  }
  return 'CUSTOM';
}

export function splitLoanNumber(loanNumber?: string): { line1: string; line2: string } {
  if (!loanNumber) return { line1: '', line2: '' };

  const match = loanNumber.match(/^(.*?-LN-\d+-)(.*)$/i);
  if (match) {
    return { line1: match[1], line2: match[2] };
  }

  const secondPrefixIdx = Math.max(loanNumber.indexOf('-VIGO-'), loanNumber.indexOf('-ATH-'));
  if (secondPrefixIdx !== -1) {
    return {
      line1: loanNumber.slice(0, secondPrefixIdx + 1),
      line2: loanNumber.slice(secondPrefixIdx + 1)
    };
  }

  const custIdx = loanNumber.indexOf('CUST-');
  if (custIdx > 0 && loanNumber[custIdx - 1] === '-') {
    return {
      line1: loanNumber.slice(0, custIdx),
      line2: loanNumber.slice(custIdx)
    };
  }

  if (loanNumber.length > 18) {
    const parts = loanNumber.split('-');
    if (parts.length >= 4) {
      const mid = Math.ceil(parts.length / 2);
      return {
        line1: parts.slice(0, mid).join('-') + '-',
        line2: parts.slice(mid).join('-')
      };
    }
  }
  return { line1: loanNumber, line2: '' };
}
