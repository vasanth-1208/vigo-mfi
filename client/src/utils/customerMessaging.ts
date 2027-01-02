import { formatShortLoanNumber } from './loanNumber';
import { BranchMessageTemplateKey, BranchMessageTemplates } from '../types';

export type CustomerMsgLang = 'EN' | 'TA';
export type CustomerMsgKind = BranchMessageTemplateKey;

export interface CustomerMessagePayload {
  customerName: string;
  loanNumber?: string;
  groupName?: string;
  receiptNumber?: string;
  amount?: number;
  paidTotal?: number;
  balanceRemaining?: number;
  partialPaid?: number;
  partialBalance?: number;
  savingsAmount?: number;
  dateText?: string;
  lastPaidDate?: string;
  statusLabel?: string;
  nextActionText?: string;
  overdueWeeks?: number;
  onTimePercent?: string;
  branchName?: string;
  branchPhone?: string;
}

const BRAND_EN = 'Vigo MFI';
const BRAND_TA = 'வீகோ MFI';

export interface MessageFieldDef {
  token: string;
  label: string;
  hint: string;
}

export const ALL_MESSAGE_FIELDS: MessageFieldDef[] = [
  { token: 'customerName', label: 'Customer Name', hint: 'Borrower name' },
  { token: 'loanNumber', label: 'Loan #', hint: 'Short loan account #' },
  { token: 'groupName', label: 'Group Name', hint: 'Allocated group' },
  { token: 'amount', label: 'Amount (₹)', hint: 'Collected or due amount' },
  { token: 'paidTotal', label: 'Total Paid', hint: 'Cumulative repaid so far' },
  { token: 'balanceRemaining', label: 'Loan Balance', hint: 'Remaining contract balance' },
  { token: 'partialPaid', label: 'Partial Paid', hint: 'Paid on current period' },
  { token: 'partialBalance', label: 'Partial Balance', hint: 'Unpaid balance of period' },
  { token: 'savingsAmount', label: 'Savings Held', hint: 'Total loan savings' },
  { token: 'date', label: 'Receipt / Due Date', hint: 'Payment or due date' },
  { token: 'lastPaidDate', label: 'Last Paid Date', hint: 'Most recent payment date' },
  { token: 'receiptNumber', label: 'Receipt #', hint: 'Collection receipt number' },
  { token: 'status', label: 'Status', hint: 'Pending / Overdue / Bad Debt' },
  { token: 'nextAction', label: 'Next Action', hint: 'Promised follow-up date & time' },
  { token: 'overdueWeeks', label: 'Overdue Count', hint: 'Unpaid installment count' },
  { token: 'onTimePercent', label: 'On-Time %', hint: 'On-time score (e.g. 90% (9/10))' },
  { token: 'branchName', label: 'Branch Name', hint: 'Branch location name' },
  { token: 'branchPhone', label: 'Branch Phone', hint: 'Branch or card phone' },
  { token: 'mfiName', label: 'MFI Name', hint: 'Vigo MFI / வீகோ MFI' }
];

export const DEFAULT_MESSAGE_TEMPLATES: BranchMessageTemplates = {
  RECEIPT: {
    EN: 'Dear {{customerName}}, thank you! Rs.{{amount}} received for Loan {{loanNumber}} on {{date}} ({{receiptNumber}}). Remaining Balance: Rs.{{balanceRemaining}}. - {{mfiName}}',
    TA: 'வணக்கம் {{customerName}}, உங்கள் கடன் ({{loanNumber}}) கணக்கில் ரூ.{{amount}} ({{date}}) ({{receiptNumber}}) பெறப்பட்டது. மீதித் தொகை: ரூ.{{balanceRemaining}}. நன்றி! - {{mfiName}}'
  },
  PARTIAL_RECEIPT: {
    EN: 'Dear {{customerName}}, Rs.{{partialPaid}} partial payment received for Loan {{loanNumber}} on {{date}} ({{receiptNumber}}). Period Balance Due: Rs.{{partialBalance}}, Total Loan Balance: Rs.{{balanceRemaining}}. - {{mfiName}}',
    TA: 'வணக்கம் {{customerName}}, கடன் ({{loanNumber}}) கணக்கில் பகுதித் தொகை ரூ.{{partialPaid}} ({{date}}) பெறப்பட்டது. இந்த வார மீதி: ரூ.{{partialBalance}}, மொத்த கடன் மீதி: ரூ.{{balanceRemaining}}. - {{mfiName}}'
  },
  LOAN_CLOSED: {
    EN: 'Dear {{customerName}}, congratulations! Your Loan {{loanNumber}} has been CLOSED cleanly on {{date}}. Total Paid: Rs.{{paidTotal}}, Savings: Rs.{{savingsAmount}}. Thank you! - {{mfiName}}',
    TA: 'வணக்கம் {{customerName}}, வாழ்த்துக்கள்! உங்கள் கடன் ({{loanNumber}}) முழுமையாக முடிக்கப்பட்டது. மொத்தம் செலுத்தியது: ரூ.{{paidTotal}}, சேமிப்பு: ரூ.{{savingsAmount}}. நன்றி! - {{mfiName}}'
  },
  REMINDER: {
    EN: 'Dear {{customerName}}, friendly reminder: your Loan {{loanNumber}} installment of Rs.{{amount}} is due on {{date}}. Kindly pay on time. - {{mfiName}} ({{branchPhone}})',
    TA: 'வணக்கம் {{customerName}}, நினைவூட்டல்: உங்கள் கடன் ({{loanNumber}}) தவணைத் தொகை ரூ.{{amount}} ({{date}}) செலுத்த வேண்டியுள்ளது. தயவுசெய்து சரியான நேரத்தில் செலுத்தவும். - {{mfiName}}'
  },
  PENDING: {
    EN: 'Dear {{customerName}}, your Loan {{loanNumber}} has a pending due of Rs.{{amount}} ({{status}}). Last Paid: {{lastPaidDate}}. Next Action: {{nextAction}}. Kindly arrange payment at the earliest. - {{mfiName}}',
    TA: 'வணக்கம் {{customerName}}, உங்கள் கடன் ({{loanNumber}}) கணக்கில் நிலுவை தொகை ரூ.{{amount}} ({{status}}) உள்ளது. கடைசி கட்டணம்: {{lastPaidDate}}. அடுத்த நடவடிக்கை: {{nextAction}}. தயவுசெய்து விரைவில் செலுத்தவும். - {{mfiName}}'
  },
  OVERDUE: {
    EN: 'URGENT: Dear {{customerName}}, your Loan {{loanNumber}} has crossed its due term with Rs.{{amount}} overdue (Remaining Loan Balance: Rs.{{balanceRemaining}}). Last Paid: {{lastPaidDate}}. Next Action: {{nextAction}}. Please settle immediately. Contact: {{branchPhone}} - {{mfiName}}',
    TA: 'அவசர அறிவிப்பு: வணக்கம் {{customerName}}, உங்கள் கடன் ({{loanNumber}}) தவணை காலம் முடிந்து ரூ.{{amount}} நிலுவையில் உள்ளது (மொத்த மீதி: ரூ.{{balanceRemaining}}). கடைசி கட்டணம்: {{lastPaidDate}}. உடனே செலுத்தவும். தொடர்புக்கு: {{branchPhone}} - {{mfiName}}'
  },
  BAD_DEBT: {
    EN: 'FINAL NOTICE: Dear {{customerName}}, Loan {{loanNumber}} stands critically overdue at Rs.{{amount}} (Total Balance: Rs.{{balanceRemaining}}). Last Paid: {{lastPaidDate}}. Contact {{branchName}} Office ({{branchPhone}}) immediately to avoid further recovery action. - {{mfiName}}',
    TA: 'இறுதி அறிவிப்பு: வணக்கம் {{customerName}}, உங்கள் கடன் ({{loanNumber}}) நீண்ட நாட்களாக செலுத்தப்படாமல் ரூ.{{amount}} (மொத்த மீதி: ரூ.{{balanceRemaining}}) நிலுவையில் உள்ளது. உடனடியாக {{branchName}} அலுவலகத்தை ({{branchPhone}}) தொடர்பு கொள்ளவும். - {{mfiName}}'
  },
  BALANCE: {
    EN: 'Dear {{customerName}}, Loan {{loanNumber}} Summary — Total Paid: Rs.{{paidTotal}}, Balance Remaining: Rs.{{balanceRemaining}}, On-Time Score: {{onTimePercent}}. - {{mfiName}}',
    TA: 'வணக்கம் {{customerName}}, கடன் ({{loanNumber}}) விபரம் — மொத்தம் செலுத்தியது: ரூ.{{paidTotal}}, மீதித் தொகை: ரூ.{{balanceRemaining}}, சரியான நேர விகிதம்: {{onTimePercent}}. - {{mfiName}}'
  }
};

export interface MessageCaseMeta {
  key: CustomerMsgKind;
  label: string;
  shortLabel: string;
  description: string;
  recommendedFields: string[];
  samplePayload: CustomerMessagePayload;
}

export const MESSAGE_CASE_LIST: MessageCaseMeta[] = [
  {
    key: 'RECEIPT',
    label: 'Payment Receipt',
    shortLabel: 'Receipt',
    description: 'Sent when a collection payment is recorded (Collections Action modal)',
    recommendedFields: ['customerName', 'loanNumber', 'amount', 'date', 'receiptNumber', 'balanceRemaining', 'mfiName'],
    samplePayload: {
      customerName: 'LAKSHMI.S',
      loanNumber: 'LN-42-C0108',
      groupName: 'THAMARAI GROUP - 42',
      amount: 750,
      paidTotal: 14500,
      balanceRemaining: 4000,
      dateText: '02/01/2027',
      receiptNumber: 'VIGO-PP-REC-001084',
      branchName: 'Punjai Puliampatti',
      branchPhone: '9876543210'
    }
  },
  {
    key: 'PARTIAL_RECEIPT',
    label: 'Partial Payment Receipt',
    shortLabel: 'Partial Receipt',
    description: 'Sent when a partial installment payment leaves a balance for the week',
    recommendedFields: ['customerName', 'loanNumber', 'partialPaid', 'partialBalance', 'date', 'receiptNumber', 'balanceRemaining', 'mfiName'],
    samplePayload: {
      customerName: 'LAKSHMI.S',
      loanNumber: 'LN-42-C0108',
      groupName: 'THAMARAI GROUP - 42',
      amount: 500,
      partialPaid: 500,
      partialBalance: 250,
      balanceRemaining: 4250,
      dateText: '02/01/2027',
      receiptNumber: 'VIGO-PP-REC-001090',
      branchName: 'Punjai Puliampatti',
      branchPhone: '9876543210'
    }
  },
  {
    key: 'LOAN_CLOSED',
    label: 'Loan Closure Confirmation',
    shortLabel: 'Loan Closed',
    description: 'Sent after full repayment / pre-closure on Collections, Loan Detail, or Customer Detail',
    recommendedFields: ['customerName', 'loanNumber', 'paidTotal', 'savingsAmount', 'date', 'mfiName'],
    samplePayload: {
      customerName: 'LAKSHMI.S',
      loanNumber: 'LN-42-C0108',
      groupName: 'THAMARAI GROUP - 42',
      amount: 24000,
      paidTotal: 24000,
      balanceRemaining: 0,
      savingsAmount: 1200,
      dateText: '02/01/2027',
      statusLabel: 'Closed',
      branchName: 'Punjai Puliampatti',
      branchPhone: '9876543210'
    }
  },
  {
    key: 'REMINDER',
    label: 'Due Reminder (Upcoming / Route)',
    shortLabel: 'Due Reminder',
    description: 'Polite reminder for an active route / upcoming installment before arrears accumulate',
    recommendedFields: ['customerName', 'loanNumber', 'amount', 'date', 'groupName', 'branchPhone', 'mfiName'],
    samplePayload: {
      customerName: 'LAKSHMI.S',
      loanNumber: 'LN-42-C0108',
      groupName: 'THAMARAI GROUP - 42',
      amount: 750,
      balanceRemaining: 4750,
      dateText: '03/01/2027',
      statusLabel: 'Upcoming Due',
      branchName: 'Punjai Puliampatti',
      branchPhone: '9876543210'
    }
  },
  {
    key: 'PENDING',
    label: 'Pending Arrears Follow-Up',
    shortLabel: 'Pending',
    description: 'Follow-up notice for active loans with missed prior weeks (Pending tab & Collections)',
    recommendedFields: ['customerName', 'loanNumber', 'amount', 'status', 'lastPaidDate', 'nextAction', 'overdueWeeks', 'mfiName'],
    samplePayload: {
      customerName: 'LAKSHMI.S',
      loanNumber: 'LN-42-C0108',
      groupName: 'THAMARAI GROUP - 42',
      amount: 1500,
      balanceRemaining: 6000,
      lastPaidDate: '18/12/2026',
      statusLabel: 'Pending',
      nextActionText: '05-01-2027 04:30 PM',
      overdueWeeks: 2,
      branchName: 'Punjai Puliampatti',
      branchPhone: '9876543210'
    }
  },
  {
    key: 'OVERDUE',
    label: 'Overdue Notice (Term Crossed)',
    shortLabel: 'Overdue',
    description: 'Urgent recovery notice after loan final due date has passed (Overdue tab & Loan Detail)',
    recommendedFields: ['customerName', 'loanNumber', 'amount', 'balanceRemaining', 'lastPaidDate', 'nextAction', 'branchPhone', 'mfiName'],
    samplePayload: {
      customerName: 'LAKSHMI.S',
      loanNumber: 'LN-42-C0108',
      groupName: 'THAMARAI GROUP - 42',
      amount: 3250,
      balanceRemaining: 3250,
      savingsAmount: 1000,
      lastPaidDate: '12/11/2026',
      statusLabel: 'Overdue',
      nextActionText: '04-01-2027 11:00 AM',
      overdueWeeks: 5,
      branchName: 'Punjai Puliampatti',
      branchPhone: '9876543210'
    }
  },
  {
    key: 'BAD_DEBT',
    label: 'Bad Debt / Final Notice',
    shortLabel: 'Bad Debt',
    description: 'Final escalation notice for Bad Debt accounts (Bad Debts tab & Loan Detail)',
    recommendedFields: ['customerName', 'loanNumber', 'amount', 'balanceRemaining', 'lastPaidDate', 'branchName', 'branchPhone', 'mfiName'],
    samplePayload: {
      customerName: 'LAKSHMI.S',
      loanNumber: 'LN-42-C0108',
      groupName: 'THAMARAI GROUP - 42',
      amount: 7500,
      balanceRemaining: 7500,
      lastPaidDate: '15/08/2026',
      statusLabel: 'Bad Debt',
      overdueWeeks: 14,
      branchName: 'Punjai Puliampatti',
      branchPhone: '9876543210'
    }
  },
  {
    key: 'BALANCE',
    label: 'Account Balance Summary',
    shortLabel: 'Balance',
    description: 'General summary sent from Customer Detail or active Loan Detail',
    recommendedFields: ['customerName', 'loanNumber', 'paidTotal', 'balanceRemaining', 'onTimePercent', 'savingsAmount', 'mfiName'],
    samplePayload: {
      customerName: 'LAKSHMI.S',
      loanNumber: 'LN-42-C0108',
      groupName: 'THAMARAI GROUP - 42',
      amount: 18000,
      paidTotal: 18000,
      balanceRemaining: 6000,
      savingsAmount: 1200,
      lastPaidDate: '29/12/2026',
      onTimePercent: '92.31% (24/26)',
      statusLabel: 'Active',
      branchName: 'Punjai Puliampatti',
      branchPhone: '9876543210'
    }
  }
];

export function createEmptyBranchMessageTemplates(): BranchMessageTemplates {
  return {
    RECEIPT: { EN: '', TA: '' },
    PARTIAL_RECEIPT: { EN: '', TA: '' },
    LOAN_CLOSED: { EN: '', TA: '' },
    REMINDER: { EN: '', TA: '' },
    PENDING: { EN: '', TA: '' },
    OVERDUE: { EN: '', TA: '' },
    BAD_DEBT: { EN: '', TA: '' },
    BALANCE: { EN: '', TA: '' }
  };
}

export function mergeBranchMessageTemplates(
  raw?: Partial<BranchMessageTemplates> | null
): BranchMessageTemplates {
  const base = createEmptyBranchMessageTemplates();
  if (!raw || typeof raw !== 'object') return base;
  for (const item of MESSAGE_CASE_LIST) {
    const pair = (raw as any)[item.key];
    if (pair && typeof pair === 'object') {
      base[item.key] = {
        EN: typeof pair.EN === 'string' ? pair.EN : '',
        TA: typeof pair.TA === 'string' ? pair.TA : ''
      };
    }
  }
  return base;
}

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

export function estimateSmsSegmentInfo(text: string): { chars: number; isUnicode: boolean; segments: number } {
  const chars = text.length;
  const isUnicode = /[^\x20-\x7E\r\n]/.test(text);
  if (chars === 0) return { chars: 0, isUnicode, segments: 0 };
  if (isUnicode) {
    return { chars, isUnicode: true, segments: chars <= 70 ? 1 : Math.ceil(chars / 67) };
  }
  return { chars, isUnicode: false, segments: chars <= 160 ? 1 : Math.ceil(chars / 153) };
}

function cleanInterpolatedMessage(rawText: string): string {
  return rawText
    .replace(/\(\s*\)/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(
      /(?:^|[\s.])(?:Last Paid Date|Last Paid|Next Action Date|Next Action|Contact|On-Time Score|On-Time|கடைசி கட்டணம்|அடுத்த நடவடிக்கை|தொடர்புக்கு|சரியான நேர விகிதம்)\s*:\s*(?=[.,;!\n]|$)[.,;]*/gi,
      ' '
    )
    .replace(/\b(?:on|On)\s+(?=[.,;!\n]|$)/g, '')
    .replace(/\(\s*[,:;\-–—]*\s*\)/g, '')
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.,;!?])/g, '$1')
        .replace(/([.,;])\s*[.,;]+/g, '$1')
        .replace(/^[\s.,;]+/, '')
        .trim()
    )
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1 && arr[idx - 1].length > 0))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function formatCustomerMessage(
  kind: CustomerMsgKind,
  lang: CustomerMsgLang,
  data: CustomerMessagePayload,
  customTemplates?: Partial<BranchMessageTemplates> | null
): string {
  const customRaw = customTemplates?.[kind]?.[lang];
  const template =
    typeof customRaw === 'string' && customRaw.trim().length > 0
      ? customRaw
      : DEFAULT_MESSAGE_TEMPLATES[kind]?.[lang] || DEFAULT_MESSAGE_TEMPLATES.BALANCE[lang];

  const fmtNum = (val: unknown) => {
    const n = Number(val ?? 0);
    return Number.isFinite(n) ? n.toLocaleString('en-IN') : '0';
  };

  const tokenValues: Record<string, string> = {
    customerName: String(data.customerName || 'Customer').trim(),
    loanNumber: data.loanNumber ? formatShortLoanNumber(data.loanNumber) : '',
    groupName: String(data.groupName || '').trim(),
    amount: fmtNum(data.amount),
    paidTotal: fmtNum(data.paidTotal),
    balanceRemaining: fmtNum(data.balanceRemaining),
    partialPaid: fmtNum(data.partialPaid ?? data.amount),
    partialBalance: fmtNum(data.partialBalance),
    savingsAmount: fmtNum(data.savingsAmount),
    date: String(data.dateText || '').trim(),
    lastPaidDate: String(data.lastPaidDate || '').trim(),
    receiptNumber: String(data.receiptNumber || '').trim(),
    status: String(data.statusLabel || (lang === 'TA' ? 'நிலுவை' : 'Pending Due')).trim(),
    nextAction: String(data.nextActionText || '').trim(),
    overdueWeeks: data.overdueWeeks !== undefined && data.overdueWeeks !== null ? String(data.overdueWeeks) : '',
    onTimePercent: String(data.onTimePercent || '').trim(),
    branchName: String(data.branchName || '').trim(),
    branchPhone: String(data.branchPhone || '').trim(),
    mfiName: lang === 'TA' ? BRAND_TA : BRAND_EN
  };

  const tokenLookup = new Map<string, string>(
    Object.entries(tokenValues).map(([k, v]) => [k.toLowerCase(), v])
  );

  const interpolated = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = tokenLookup.get(String(key).toLowerCase());
    return val !== undefined ? val : '';
  });

  return cleanInterpolatedMessage(interpolated);
}
