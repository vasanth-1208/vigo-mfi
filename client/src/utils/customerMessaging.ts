import { formatShortLoanNumber } from './loanNumber';

export type CustomerMsgLang = 'EN' | 'TA';
export type CustomerMsgKind = 'RECEIPT' | 'REMINDER' | 'BALANCE';

export interface CustomerMessagePayload {
  customerName: string;
  loanNumber?: string;
  receiptNumber?: string;
  amount?: number;
  paidTotal?: number;
  balanceRemaining?: number;
  dateText?: string;
  statusLabel?: string;
  nextActionText?: string;
}

const BRAND_EN = 'Vigo MFI';
const BRAND_TA = 'வீகோ MFI';

export function normalizeIndianPhone(rawPhone?: string | null): string {
  if (!rawPhone) return '';
  const parts = String(rawPhone).split(/[/,]/);
  for (const part of parts) {
    const digits = part.replace(/\D/g, '');
    const stripped = digits.length > 10 && digits.startsWith('91')
      ? digits.slice(-10)
      : digits.length > 10 && digits.startsWith('0')
      ? digits.slice(-10)
      : digits;
    if (/^[6-9]\d{9}$/.test(stripped)) {
      return stripped;
    }
  }
  return '';
}

export function buildSmsUrl(rawPhone: string | undefined | null, text: string): string {
  const phone = normalizeIndianPhone(rawPhone);
  if (!phone) return '';
  return `sms:${phone}?body=${encodeURIComponent(text)}`;
}

export function buildWhatsAppUrl(rawPhone: string | undefined | null, text: string): string {
  const phone = normalizeIndianPhone(rawPhone);
  if (!phone) return '';
  return `https://wa.me/91${phone}?text=${encodeURIComponent(text)}`;
}

export function formatCustomerMessage(
  kind: CustomerMsgKind,
  lang: CustomerMsgLang,
  data: CustomerMessagePayload
): string {
  const cust = String(data.customerName || 'Customer').trim();
  const loan = data.loanNumber ? formatShortLoanNumber(data.loanNumber) : '';
  const amt = Number(data.amount || 0).toLocaleString('en-IN');
  const paid = Number(data.paidTotal || 0).toLocaleString('en-IN');
  const bal = Number(data.balanceRemaining ?? 0).toLocaleString('en-IN');
  const dt = data.dateText || '';
  const rcp = data.receiptNumber ? ` (${data.receiptNumber})` : '';
  const status = data.statusLabel || (lang === 'TA' ? 'நிலுவை' : 'Pending Due');
  const nextPartEn = data.nextActionText ? ` Next Action: ${data.nextActionText}.` : '';
  const nextPartTa = data.nextActionText ? ` அடுத்த நடவடிக்கை: ${data.nextActionText}.` : '';

  if (kind === 'RECEIPT') {
    if (lang === 'TA') {
      return `வணக்கம் ${cust}, உங்கள் கடன்${loan ? ` (${loan})` : ''} கணக்கில் ரூ.${amt}${dt ? ` (${dt})` : ''}${rcp} பெறப்பட்டது. மீதித் தொகை: ரூ.${bal}. நன்றி! - ${BRAND_TA}`;
    }
    return `Dear ${cust}, thank you! Rs.${amt} received for Loan${loan ? ` ${loan}` : ''}${dt ? ` on ${dt}` : ''}${rcp}. Remaining Balance: Rs.${bal}. - ${BRAND_EN}`;
  }

  if (kind === 'REMINDER') {
    if (lang === 'TA') {
      return `வணக்கம் ${cust}, உங்கள் கடன்${loan ? ` (${loan})` : ''} கணக்கில் நிலுவை தொகை ரூ.${amt} (${status}) உள்ளது.${nextPartTa} தயவுசெய்து விரைவில் செலுத்தவும். - ${BRAND_TA}`;
    }
    return `Dear ${cust}, your Loan${loan ? ` ${loan}` : ''} has a pending due of Rs.${amt} (${status}).${nextPartEn} Kindly arrange payment at the earliest. - ${BRAND_EN}`;
  }

  if (lang === 'TA') {
    return `வணக்கம் ${cust}, கடன்${loan ? ` (${loan})` : ''} விபரம் — மொத்தம் செலுத்தியது: ரூ.${paid}, மீதித் தொகை: ரூ.${bal}. - ${BRAND_TA}`;
  }
  return `Dear ${cust}, Loan${loan ? ` ${loan}` : ''} Summary — Total Paid: Rs.${paid}, Balance Remaining: Rs.${bal}. - ${BRAND_EN}`;
}
