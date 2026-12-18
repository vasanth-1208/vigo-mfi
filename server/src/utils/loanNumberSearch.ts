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
