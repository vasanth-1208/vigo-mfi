import { jsPDF } from 'jspdf';
import { formatCollectedDateTime, getIstDateString } from './dateUtils';
import { formatInstallmentStatusLabel, formatLoanStatusLabel } from './loanStatusLabel';
import { getInstallmentUnits } from './scheduleLabel';
import { formatShortCustomerId, formatShortLoanNumber } from './loanNumber';
import { formatGuardianDisplay } from './phoneValidation';

export interface GenerateLoanStatementPdfParams {
  loan: any;
  customer?: any;
  installments: any[];
  payments: any[];
  branch?: any;
}

const BRAND_PRIMARY: [number, number, number] = [22, 75, 41]; // #164b29 Vigo Emerald
const BRAND_ACCENT: [number, number, number] = [16, 185, 129]; // #10b981 Emerald Accent
const BRAND_SOFT_BG: [number, number, number] = [245, 252, 248];
const HEADER_SUB_BAR: [number, number, number] = [225, 243, 233];
const DARK_HEADER: [number, number, number] = [19, 53, 33];
const DARK_STONE: [number, number, number] = [28, 25, 23];
const MUTED_STONE: [number, number, number] = [88, 96, 90];
const BORDER_TAN: [number, number, number] = [184, 214, 196];
const GRID_LINE: [number, number, number] = [218, 235, 224];
const ROW_ALT_BG: [number, number, number] = [248, 253, 250];
const EMERALD_TEXT: [number, number, number] = [4, 120, 87];
const ROSE_TEXT: [number, number, number] = [190, 18, 60];

interface LoadedLogo {
  dataUrl: string;
  aspectRatio: number;
}

let cachedLogo: LoadedLogo | null = null;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function measureImageAspect(dataUrl: string, fallbackRatio: number): Promise<number> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(fallbackRatio);
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve(img.naturalWidth / img.naturalHeight);
      } else {
        resolve(fallbackRatio);
      }
    };
    img.onerror = () => resolve(fallbackRatio);
    img.src = dataUrl;
  });
}

async function loadLogoPng(): Promise<LoadedLogo | null> {
  if (cachedLogo) return cachedLogo;
  try {
    const resp = await fetch('/logo.png');
    if (!resp.ok) return null;
    const buf = await resp.arrayBuffer();
    const dataUrl = `data:image/png;base64,${arrayBufferToBase64(buf)}`;
    const aspectRatio = await measureImageAspect(dataUrl, 640 / 315);
    cachedLogo = { dataUrl, aspectRatio };
    return cachedLogo;
  } catch {
    return null;
  }
}

function fmtRs(val: any): string {
  const n = Math.round(Number(val) || 0);
  return `Rs. ${n.toLocaleString('en-IN')}`;
}

function fmtIstDate(val: any): string {
  if (!val) return '-';
  const dt = new Date(val);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Kolkata'
  });
}

function fmtIstDateTime(val: any): string {
  if (!val) return '-';
  const dt = new Date(val);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata'
  });
}

function sanitizePdfText(str: any): string {
  return String(str ?? '')
    .replace(/₹/g, 'Rs.')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeReceiptBreakdown(payment: any, loan: any) {
  const allocs = Array.isArray(payment?.allocations) ? payment.allocations : [];
  let pAmt = 0;
  let iAmt = 0;
  let sAmt = 0;
  for (const a of allocs) {
    pAmt += Number(a?.principalPortion || 0);
    iAmt += Number(a?.interestPortion || 0);
    sAmt += Number(a?.savingsPortion || 0);
  }
  const totalAmt = Number(payment?.amount || 0);
  if (pAmt + iAmt + sAmt <= 0 && totalAmt > 0) {
    const loanBase = Math.max(1, (Number(loan?.principal) || 0) + (Number(loan?.interestAmount) || 0));
    pAmt = Math.round(totalAmt * ((Number(loan?.principal) || 0) / loanBase));
    iAmt = Math.max(0, totalAmt - pAmt);
  }
  return { pAmt, iAmt, sAmt, totalAmt };
}

function getStatusPillStyle(statusLabel: string): {
  bg: [number, number, number];
  border: [number, number, number];
  text: [number, number, number];
} {
  const s = String(statusLabel || '').toUpperCase();
  if (s === 'PAID' || s === 'ACTIVE') {
    return { bg: [209, 250, 229], border: [110, 231, 183], text: [6, 95, 70] };
  }
  if (s === 'UPCOMING') {
    return { bg: [224, 242, 254], border: [125, 211, 252], text: [7, 89, 133] };
  }
  if (s === 'OVERDUE') {
    return { bg: [255, 228, 230], border: [253, 164, 175], text: [159, 18, 57] };
  }
  if (s === 'BAD DEBTS' || s === 'BAD_DEBT') {
    return { bg: [243, 232, 255], border: [216, 180, 254], text: [88, 28, 135] };
  }
  if (s === 'PENDING' || s === 'PARTIAL') {
    return { bg: [254, 243, 199], border: [252, 211, 77], text: [146, 64, 14] };
  }
  if (s === 'DISCOUNT' || s === 'WAIVED') {
    return { bg: [237, 233, 254], border: [196, 181, 253], text: [91, 33, 182] };
  }
  return { bg: [241, 245, 249], border: [203, 213, 225], text: [51, 65, 85] };
}

function drawStatusPill(
  doc: jsPDF,
  label: string,
  centerX: number,
  topY: number,
  pillW: number,
  pillH: number
) {
  const clean = sanitizePdfText(label || 'PENDING');
  const style = getStatusPillStyle(clean);
  const x = centerX - pillW / 2;
  doc.setFillColor(...style.bg);
  doc.setDrawColor(...style.border);
  doc.setLineWidth(0.25);
  doc.roundedRect(x, topY, pillW, pillH, 1.2, 1.2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.2);
  doc.setTextColor(...style.text);
  doc.text(clean, centerX, topY + pillH - 1.2, { align: 'center' });
}

export async function generateLoanStatementPdf({
  loan,
  customer,
  installments = [],
  payments = [],
  branch
}: GenerateLoanStatementPdfParams): Promise<jsPDF> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 11;
  const contentWidth = pageWidth - marginX * 2;
  const bottomLimit = pageHeight - 13;

  const customerObj = customer || (typeof loan?.customerId === 'object' ? loan.customerId : {}) || {};
  const branchObj = branch || (typeof loan?.branchId === 'object' ? loan.branchId : {}) || {};
  const groupObj = typeof loan?.groupId === 'object' ? loan.groupId : {};
  const instUnits = getInstallmentUnits(loan);

  const logo = await loadLogoPng();

  // ================= EXECUTIVE HEADER BANNER =================
  const headerH = 29;
  doc.setFillColor(...BRAND_PRIMARY);
  doc.rect(0, 0, pageWidth, headerH, 'F');
  doc.setFillColor(...BRAND_ACCENT);
  doc.rect(0, headerH, pageWidth, 1.2, 'F');

  let titleX = marginX;
  if (logo) {
    try {
      const boxH = 21;
      const boxPad = 1.6;
      const innerH = boxH - boxPad * 2;
      const innerW = Math.min(38, Math.max(18, innerH * logo.aspectRatio));
      const boxW = innerW + boxPad * 2;
      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(...BRAND_ACCENT);
      doc.setLineWidth(0.35);
      doc.roundedRect(marginX, 4, boxW, boxH, 2.2, 2.2, 'FD');
      doc.addImage(logo.dataUrl, 'PNG', marginX + boxPad, 4 + boxPad, innerW, innerH);
      titleX = marginX + boxW + 4.5;
    } catch {
      titleX = marginX;
    }
  }

  doc.setTextColor(167, 243, 208);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.text('VIGO MICRO FINANCE INSTITUTION', titleX, 9);

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14.5);
  doc.text('LOAN ACCOUNT STATEMENT', titleX, 15.2);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(209, 250, 229);
  const branchSub = [
    branchObj?.name ? `Branch: ${branchObj.name}${branchObj.code ? ` (${branchObj.code})` : ''}` : 'All Branches',
    branchObj?.phone ? `Ph: ${branchObj.phone}` : ''
  ]
    .filter(Boolean)
    .join('  |  ');
  doc.text(sanitizePdfText(branchSub), titleX, 20.6);

  doc.setFontSize(7.6);
  doc.setTextColor(255, 255, 255);
  doc.text(
    `Generated: ${fmtIstDateTime(new Date())} IST   •   Account: ${formatShortLoanNumber(loan?.loanNumber || '-')}`,
    titleX,
    25.4
  );

  let y = 34.5;

  // ================= TWO BOXED PROFILE CARDS =================
  const colGap = 4;
  const halfW = (contentWidth - colGap) / 2;
  const leftLabelW = 21;
  const rightLabelW = 28;
  const cardHdrH = 7.2;

  const guardianText = formatGuardianDisplay(
    loan?.spouseName || customerObj?.spouseName,
    loan?.guardianRelation || customerObj?.guardianRelation
  );
  const custName = sanitizePdfText(customerObj?.name || loan?.customerName || '-');
  const custIdText = formatShortCustomerId(customerObj?.customerId || '-');
  const custPhone = sanitizePdfText(customerObj?.phone || loan?.customerPhone || '-');
  const custAddr = sanitizePdfText(
    [customerObj?.address, customerObj?.area || loan?.area].filter(Boolean).join(', ') || '-'
  );
  const nomineeText = sanitizePdfText(
    [
      loan?.nomineeName || customerObj?.nomineeName || '-',
      loan?.nomineeRelationship || customerObj?.nomineeRelationship ? `(${loan?.nomineeRelationship || customerObj?.nomineeRelationship})` : '',
      loan?.nomineePhone || customerObj?.nomineePhone ? `- ${loan?.nomineePhone || customerObj?.nomineePhone}` : ''
    ]
      .filter(Boolean)
      .join(' ')
  );
  const groupText = sanitizePdfText(
    `${groupObj?.name || loan?.groupName || '-'}${groupObj?.groupCode ? ` (#${groupObj.groupCode})` : ''} • ${groupObj?.collectionDay || loan?.collectionDay || '-'}`
  );
  const staffText = sanitizePdfText(
    loan?.assignedStaffId?.name || loan?.assignedStaffName || groupObj?.staffName || '-'
  );

  const leftRows: Array<[string, string]> = [
    ['Customer', `${custName} (${custIdText})`],
    ['Guardian', guardianText || '-'],
    ['Phone', custPhone],
    ['Address', custAddr],
    ['Nominee', nomineeText],
    ['Group / Day', groupText],
    ['Field Staff', staffText]
  ];

  const principal = Number(loan?.principal || 0);
  const interest = Number(loan?.interestAmount || 0);
  const savings = Number(loan?.savingsAmount || 0);
  const docCharges = Number(loan?.docCharges || 0);
  const discount = Number(loan?.earlySettlementDiscount || 0);
  const totalPayable = Number(loan?.totalPayable || principal + interest + savings);
  const totalPaid = Number(loan?.totalPaid || 0);
  const outstandingTotal = Number(loan?.outstandingTotal ?? Math.max(0, totalPayable - totalPaid));
  const tenureLabel = `${loan?.tenureWeeks || installments.length || 0} ${instUnits.plural}`;
  const loanStatusText = formatLoanStatusLabel(loan?.status || 'ACTIVE');
  const activePayments = [...payments]
    .filter((p) => !p?.isReversed)
    .sort(
      (a, b) =>
        new Date(a?.paymentDate || a?.createdAt || 0).getTime() -
        new Date(b?.paymentDate || b?.createdAt || 0).getTime()
    );

  const rightRows: Array<[string, string, [number, number, number]?]> = [
    ['Loan / Cycle', `${formatShortLoanNumber(loan?.loanNumber || '-')}  •  Cycle ${loan?.cycle || 1}`],
    ['Disbursed', `${fmtIstDate(loan?.disbursedDate)}  •  ${tenureLabel}${loan?.closedDate ? ` (Closed ${fmtIstDate(loan.closedDate)})` : ''}`],
    ['Principal + Int', `${fmtRs(principal)} + ${fmtRs(interest)} (Doc: ${fmtRs(docCharges)})`],
    ['Savings / Total', `Sav: ${fmtRs(savings)}  |  Contract: ${fmtRs(totalPayable)}`],
    ['Int Discount', discount > 0 ? `${fmtRs(discount)} (Settlement Waiver)` : 'Nil'],
    ['Collected', `${fmtRs(totalPaid)} (${activePayments.length} receipts)`, EMERALD_TEXT],
    ['Balance Due', fmtRs(outstandingTotal), outstandingTotal > 0 ? ROSE_TEXT : EMERALD_TEXT]
  ];

  doc.setFontSize(7.4);
  const prepCardRows = (
    rows: Array<[string, string, [number, number, number]?]>,
    valMaxW: number
  ) =>
    rows.map(([k, v, c]) => {
      const lines = doc.splitTextToSize(sanitizePdfText(v), valMaxW).slice(0, 2) as string[];
      const rowH = Math.max(5.1, lines.length * 3.5 + 1.8);
      return { k, lines: lines.length ? lines : ['-'], c, rowH };
    });

  const leftPrepared = prepCardRows(leftRows, halfW - leftLabelW - 5);
  const rightPrepared = prepCardRows(rightRows, halfW - rightLabelW - 5);
  const leftBodyH = leftPrepared.reduce((s, r) => s + r.rowH, 0);
  const rightBodyH = rightPrepared.reduce((s, r) => s + r.rowH, 0);
  const cardH = cardHdrH + Math.max(leftBodyH, rightBodyH) + 2.5;

  const drawProfileCard = (
    cardX: number,
    title: string,
    prepared: ReturnType<typeof prepCardRows>,
    lblW: number,
    statusBadge?: string
  ) => {
    doc.setFillColor(...BRAND_SOFT_BG);
    doc.setDrawColor(...BORDER_TAN);
    doc.setLineWidth(0.35);
    doc.roundedRect(cardX, y, halfW, cardH, 2, 2, 'FD');

    doc.setFillColor(...HEADER_SUB_BAR);
    doc.rect(cardX + 0.2, y + 0.2, halfW - 0.4, cardHdrH - 0.2, 'F');
    doc.setDrawColor(...BORDER_TAN);
    doc.line(cardX, y + cardHdrH, cardX + halfW, y + cardHdrH);

    doc.setTextColor(...BRAND_PRIMARY);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.text(title, cardX + 3, y + 4.9);

    if (statusBadge) {
      drawStatusPill(doc, statusBadge, cardX + halfW - 13, y + 1.4, 21, 4.4);
    }

    let cy = y + cardHdrH + 1.2;
    prepared.forEach((row, idx) => {
      if (idx > 0) {
        doc.setDrawColor(...GRID_LINE);
        doc.setLineWidth(0.18);
        doc.line(cardX + 2.5, cy - 0.9, cardX + halfW - 2.5, cy - 0.9);
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(...MUTED_STONE);
      doc.text(`${row.k}:`, cardX + 3, cy + 2.9);

      doc.setFont('helvetica', row.c ? 'bold' : 'normal');
      doc.setFontSize(7.4);
      doc.setTextColor(...(row.c || DARK_STONE));
      row.lines.forEach((ln, li) => {
        doc.text(ln, cardX + 3 + lblW, cy + 2.9 + li * 3.5);
      });
      cy += row.rowH;
    });
  };

  drawProfileCard(marginX, 'CUSTOMER & GROUP PROFILE', leftPrepared, leftLabelW);
  drawProfileCard(marginX + halfW + colGap, 'LOAN CONTRACT & SUMMARY', rightPrepared, rightLabelW, loanStatusText);

  y += cardH + 4.5;

  // ================= 4-BOX KPI SUMMARY STRIP =================
  const kpiGap = 3;
  const kpiW = (contentWidth - kpiGap * 3) / 4;
  const kpiH = 14.5;
  const kpiBoxes: Array<{
    label: string;
    value: string;
    sub: string;
    valColor: [number, number, number];
    bg: [number, number, number];
  }> = [
    {
      label: 'LOAN PRINCIPAL',
      value: fmtRs(principal),
      sub: `Doc Charges: ${fmtRs(docCharges)}`,
      valColor: DARK_STONE,
      bg: [250, 253, 251]
    },
    {
      label: 'CONTRACT PAYABLE',
      value: fmtRs(totalPayable),
      sub: `Int ${fmtRs(interest)} + Sav ${fmtRs(savings)}`,
      valColor: BRAND_PRIMARY,
      bg: [244, 252, 247]
    },
    {
      label: 'TOTAL COLLECTED',
      value: fmtRs(totalPaid),
      sub: `${activePayments.length} Repayment Receipts`,
      valColor: EMERALD_TEXT,
      bg: [240, 253, 246]
    },
    {
      label: 'BALANCE REMAINING',
      value: fmtRs(outstandingTotal),
      sub: discount > 0 ? `Waiver: ${fmtRs(discount)}` : 'Net Balance Due',
      valColor: outstandingTotal > 0 ? ROSE_TEXT : EMERALD_TEXT,
      bg: outstandingTotal > 0 ? [255, 245, 247] : [240, 253, 246]
    }
  ];

  kpiBoxes.forEach((box, idx) => {
    const bx = marginX + idx * (kpiW + kpiGap);
    doc.setFillColor(...box.bg);
    doc.setDrawColor(...BORDER_TAN);
    doc.setLineWidth(0.3);
    doc.roundedRect(bx, y, kpiW, kpiH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.4);
    doc.setTextColor(...MUTED_STONE);
    doc.text(box.label, bx + 2.8, y + 4.1);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...box.valColor);
    doc.text(box.value, bx + 2.8, y + 9.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.3);
    doc.setTextColor(...MUTED_STONE);
    doc.text(doc.splitTextToSize(box.sub, kpiW - 5)[0] || '', bx + 2.8, y + 12.8);
  });

  y += kpiH + 6.5;

  const ensureSpace = (neededMm: number, onNewPage?: () => void) => {
    if (y + neededMm > bottomLimit) {
      doc.addPage();
      y = 13;
      if (onNewPage) onNewPage();
    }
  };

  // ================= SECTION 1: CHRONOLOGICAL REPAYMENT STATEMENT (NO RECEIPT # COLUMN) =================
  const rCols = [
    marginX,
    marginX + 9,
    marginX + 49,
    marginX + 65,
    marginX + 102,
    marginX + 124,
    marginX + 152,
    marginX + 170,
    marginX + contentWidth
  ];

  const drawVerticalDividers = (cols: number[], topY: number, rowH: number, color = GRID_LINE) => {
    doc.setDrawColor(...color);
    doc.setLineWidth(0.2);
    for (let i = 1; i < cols.length - 1; i += 1) {
      doc.line(cols[i], topY, cols[i], topY + rowH);
    }
  };

  const drawSectionTitleBar = (title: string, badge?: string) => {
    doc.setFillColor(...HEADER_SUB_BAR);
    doc.setDrawColor(...BORDER_TAN);
    doc.setLineWidth(0.3);
    doc.roundedRect(marginX, y, contentWidth, 6.8, 1.5, 1.5, 'FD');
    doc.setTextColor(...BRAND_PRIMARY);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.text(title, marginX + 3, y + 4.7);
    if (badge) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(...MUTED_STONE);
      doc.text(badge, marginX + contentWidth - 3, y + 4.6, { align: 'right' });
    }
    y += 7.4;
  };

  const drawReceiptsHeader = () => {
    const hdrH = 6.8;
    doc.setFillColor(...BRAND_PRIMARY);
    doc.setDrawColor(...BRAND_PRIMARY);
    doc.setLineWidth(0.3);
    doc.rect(marginX, y, contentWidth, hdrH, 'FD');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.text('#', (rCols[0] + rCols[1]) / 2, y + 4.6, { align: 'center' });
    doc.text('Collected Date & Time', rCols[1] + 2, y + 4.6);
    doc.text('Mode', (rCols[2] + rCols[3]) / 2, y + 4.6, { align: 'center' });
    doc.text('Collector', rCols[3] + 2, y + 4.6);
    doc.text(instUnits.plural, rCols[4] + 2, y + 4.6);
    doc.text('P / I / S', (rCols[5] + rCols[6]) / 2, y + 4.6, { align: 'center' });
    doc.text('Paid', rCols[7] - 2, y + 4.6, { align: 'right' });
    doc.text('Balance', rCols[8] - 2, y + 4.6, { align: 'right' });
    drawVerticalDividers(rCols, y, hdrH, [45, 110, 68]);
    y += hdrH;
  };

  drawSectionTitleBar(
    '1. CHRONOLOGICAL REPAYMENT RECEIPT STATEMENT',
    `${activePayments.length} Receipt${activePayments.length === 1 ? '' : 's'}`
  );
  drawReceiptsHeader();

  const sumReceipts = activePayments.reduce((s, p) => s + Number(p?.amount || 0), 0);
  const startContractCeiling = Math.max(totalPayable - discount, sumReceipts + outstandingTotal);
  let runningBal = startContractCeiling;
  let totRecP = 0;
  let totRecI = 0;
  let totRecS = 0;
  let totRecAmt = 0;

  if (activePayments.length === 0) {
    doc.setDrawColor(...BORDER_TAN);
    doc.rect(marginX, y, contentWidth, 8, 'S');
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8);
    doc.setTextColor(...MUTED_STONE);
    doc.text('No repayment receipts recorded for this loan yet.', marginX + 4, y + 5.2);
    y += 8;
  } else {
    activePayments.forEach((p, idx) => {
      ensureSpace(6.4, drawReceiptsHeader);
      const { pAmt, iAmt, sAmt, totalAmt } = computeReceiptBreakdown(p, loan);
      totRecP += pAmt;
      totRecI += iAmt;
      totRecS += sAmt;
      totRecAmt += totalAmt;
      runningBal = Math.max(0, runningBal - totalAmt);

      const dateStr = sanitizePdfText(
        formatCollectedDateTime(p.paymentDate, p.createdAt, {
          style: 'numeric',
          isSynthetic: Boolean(p.isSyntheticLedger)
        })
      );
      const modeStr = p.paymentMethod === 'BANK_TRANSFER' ? 'BANK' : sanitizePdfText(p.paymentMethod || 'CASH').slice(0, 6);
      const collectorStr = sanitizePdfText(
        p.collectorId?.name || p.collectorName || loan?.assignedStaffId?.name || loan?.assignedStaffName || 'Staff'
      );
      const weeksCovered = Array.isArray(p.allocations) && p.allocations.length > 0
        ? p.allocations.map((a: any) => `${instUnits.shortCode}${a.installmentNumber}`).join(', ')
        : '-';
      const pisStr = `${Math.round(pAmt)} / ${Math.round(iAmt)} / ${Math.round(sAmt)}`;
      const rH = 6.2;

      if (idx % 2 === 1) {
        doc.setFillColor(...ROW_ALT_BG);
        doc.rect(marginX, y, contentWidth, rH, 'F');
      }
      doc.setDrawColor(...BORDER_TAN);
      doc.setLineWidth(0.25);
      doc.rect(marginX, y, contentWidth, rH, 'S');
      drawVerticalDividers(rCols, y, rH);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(...MUTED_STONE);
      doc.text(String(idx + 1), (rCols[0] + rCols[1]) / 2, y + 4.3, { align: 'center' });

      doc.setTextColor(...DARK_STONE);
      doc.text(doc.splitTextToSize(dateStr, 36)[0] || '-', rCols[1] + 2, y + 4.3);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.text(modeStr, (rCols[2] + rCols[3]) / 2, y + 4.3, { align: 'center' });

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.text(doc.splitTextToSize(collectorStr, 33)[0] || '-', rCols[3] + 2, y + 4.3);
      doc.text(doc.splitTextToSize(weeksCovered, 19)[0] || '-', rCols[4] + 2, y + 4.3);
      doc.text(doc.splitTextToSize(pisStr, 25)[0] || '-', (rCols[5] + rCols[6]) / 2, y + 4.3, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(...EMERALD_TEXT);
      doc.text(fmtRs(totalAmt), rCols[7] - 2, y + 4.3, { align: 'right' });

      doc.setTextColor(...DARK_STONE);
      doc.text(fmtRs(runningBal), rCols[8] - 2, y + 4.3, { align: 'right' });

      y += rH;
    });

    ensureSpace(6.8, drawReceiptsHeader);
    const totH = 6.6;
    doc.setFillColor(...HEADER_SUB_BAR);
    doc.setDrawColor(...BORDER_TAN);
    doc.setLineWidth(0.3);
    doc.rect(marginX, y, contentWidth, totH, 'FD');
    drawVerticalDividers(rCols, y, totH, BORDER_TAN);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.1);
    doc.setTextColor(...BRAND_PRIMARY);
    doc.text(`TOTAL (${activePayments.length} Receipts)`, rCols[1] + 2, y + 4.5);
    doc.setTextColor(...DARK_STONE);
    doc.text(
      `${Math.round(totRecP)} / ${Math.round(totRecI)} / ${Math.round(totRecS)}`,
      (rCols[5] + rCols[6]) / 2,
      y + 4.5,
      { align: 'center' }
    );
    doc.setTextColor(...EMERALD_TEXT);
    doc.text(fmtRs(totRecAmt), rCols[7] - 2, y + 4.5, { align: 'right' });
    doc.setTextColor(...(outstandingTotal > 0 ? ROSE_TEXT : EMERALD_TEXT));
    doc.text(fmtRs(outstandingTotal), rCols[8] - 2, y + 4.5, { align: 'right' });
    y += totH;
  }

  y += 6.5;

  // ================= SECTION 2: COMPLETE INSTALLMENT SCHEDULE (WITH BOXES & STATUS PILLS) =================
  const paymentsByInst: Record<string, any[]> = {};
  for (const p of activePayments) {
    for (const a of p?.allocations || []) {
      const k = a?.installmentId ? String(a.installmentId) : '';
      if (!k) continue;
      if (!paymentsByInst[k]) paymentsByInst[k] = [];
      if (!paymentsByInst[k].some((ep) => String(ep._id) === String(p._id))) {
        paymentsByInst[k].push({ ...p, allocObj: a });
      }
    }
  }

  const sCols = [
    marginX,
    marginX + 9,
    marginX + 28,
    marginX + 65,
    marginX + 82,
    marginX + 99,
    marginX + 115,
    marginX + 131,
    marginX + 149,
    marginX + 166,
    marginX + contentWidth
  ];

  const drawScheduleHeader = () => {
    const hdrH = 6.8;
    doc.setFillColor(...DARK_HEADER);
    doc.setDrawColor(...DARK_HEADER);
    doc.setLineWidth(0.3);
    doc.rect(marginX, y, contentWidth, hdrH, 'FD');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.text(instUnits.shortAbbr, (sCols[0] + sCols[1]) / 2, y + 4.6, { align: 'center' });
    doc.text('Due Date', sCols[1] + 1.8, y + 4.6);
    doc.text('Collected Date & Time', sCols[2] + 1.8, y + 4.6);
    doc.text('Expected', sCols[4] - 1.5, y + 4.6, { align: 'right' });
    doc.text('Principal', sCols[5] - 1.5, y + 4.6, { align: 'right' });
    doc.text('Interest', sCols[6] - 1.5, y + 4.6, { align: 'right' });
    doc.text('Savings', sCols[7] - 1.5, y + 4.6, { align: 'right' });
    doc.text('Paid', sCols[8] - 1.5, y + 4.6, { align: 'right' });
    doc.text('Balance', sCols[9] - 1.5, y + 4.6, { align: 'right' });
    doc.text('Status', (sCols[9] + sCols[10]) / 2, y + 4.6, { align: 'center' });
    drawVerticalDividers(sCols, y, hdrH, [42, 92, 62]);
    y += hdrH;
  };

  ensureSpace(22);
  drawSectionTitleBar(
    `2. COMPLETE ${instUnits.singular.toUpperCase()} SCHEDULE (INCLUDING PARTIAL SPLITS)`,
    `${installments.length} ${instUnits.plural}`
  );
  drawScheduleHeader();

  const sortedInsts = [...installments].sort((a, b) => Number(a.installmentNumber || 0) - Number(b.installmentNumber || 0));
  const lastInstDueKey = sortedInsts.length > 0 && sortedInsts[sortedInsts.length - 1]?.dueDate
    ? getIstDateString(sortedInsts[sortedInsts.length - 1].dueDate)
    : '';
  const isLastCrossed =
    String(loan?.status || '').toUpperCase() === 'CLOSED_OD' ||
    (Boolean(lastInstDueKey) && lastInstDueKey < getIstDateString());

  let sumExp = 0;
  let sumPrin = 0;
  let sumInt = 0;
  let sumSav = 0;
  let sumPaid = 0;
  let sumBal = 0;

  sortedInsts.forEach((inst, idx) => {
    ensureSpace(6.4, drawScheduleHeader);
    const instPays = [...(paymentsByInst[String(inst._id)] || [])].sort(
      (a, b) => new Date(a.paymentDate || a.createdAt || 0).getTime() - new Date(b.paymentDate || b.createdAt || 0).getTime()
    );
    const hasMulti = instPays.length > 1;
    const isWaivedOrDiscount = inst.status === 'DISCOUNT' || inst.status === 'WAIVED';
    const displayStatus = formatInstallmentStatusLabel(inst.status, inst.dueDate, isLastCrossed);

    const expAmt = Number(inst.expectedAmount || 0);
    const allocP = Number(inst.allocatedPrincipal || 0);
    const allocI = Number(inst.allocatedInterest || 0);
    const allocS = Number(inst.allocatedSavings || 0);
    const paidAmt = Number(inst.paidAmount || 0);
    const balAmt = Number(inst.balanceAmount || 0);

    sumExp += expAmt;
    sumPrin += allocP;
    sumInt += allocI;
    sumSav += allocS;
    sumPaid += paidAmt;
    sumBal += balAmt;

    const rH = 6.2;
    if (idx % 2 === 1) {
      doc.setFillColor(...ROW_ALT_BG);
      doc.rect(marginX, y, contentWidth, rH, 'F');
    }
    doc.setDrawColor(...BORDER_TAN);
    doc.setLineWidth(0.25);
    doc.rect(marginX, y, contentWidth, rH, 'S');
    drawVerticalDividers(sCols, y, rH);

    const collectedStr = isWaivedOrDiscount
      ? (inst.status === 'DISCOUNT' ? 'Interest Discount' : 'Waived')
      : inst.paidDate
        ? (hasMulti
            ? `${instPays.length} Parts (${formatCollectedDateTime(inst.paidDate, inst.paidCreatedAt, { style: 'numeric' })})`
            : formatCollectedDateTime(inst.paidDate, inst.paidCreatedAt, { style: 'numeric' }))
        : '-';

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...DARK_STONE);
    doc.text(`${instUnits.shortCode}${inst.installmentNumber}`, (sCols[0] + sCols[1]) / 2, y + 4.3, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.text(fmtIstDate(inst.dueDate), sCols[1] + 1.8, y + 4.3);
    doc.text(doc.splitTextToSize(sanitizePdfText(collectedStr), 34)[0] || '-', sCols[2] + 1.8, y + 4.3);
    doc.text(fmtRs(expAmt), sCols[4] - 1.5, y + 4.3, { align: 'right' });
    doc.text(fmtRs(allocP), sCols[5] - 1.5, y + 4.3, { align: 'right' });
    doc.text(fmtRs(allocI), sCols[6] - 1.5, y + 4.3, { align: 'right' });
    doc.text(fmtRs(allocS), sCols[7] - 1.5, y + 4.3, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...(paidAmt > 0 ? EMERALD_TEXT : DARK_STONE));
    doc.text(fmtRs(paidAmt), sCols[8] - 1.5, y + 4.3, { align: 'right' });

    doc.setTextColor(...(balAmt > 0 ? ROSE_TEXT : DARK_STONE));
    doc.text(fmtRs(balAmt), sCols[9] - 1.5, y + 4.3, { align: 'right' });

    drawStatusPill(doc, displayStatus || 'PENDING', (sCols[9] + sCols[10]) / 2, y + 1.0, 19.5, 4.2);

    y += rH;

    if (hasMulti) {
      instPays.forEach((part, pIdx) => {
        ensureSpace(5.4, drawScheduleHeader);
        const alloc = part.allocObj || {};
        const pH = 5.3;
        doc.setFillColor(240, 253, 244);
        doc.setDrawColor(187, 247, 208);
        doc.setLineWidth(0.2);
        doc.rect(marginX, y, contentWidth, pH, 'FD');

        const partDtStr = sanitizePdfText(
          formatCollectedDateTime(part.paymentDate, part.createdAt, {
            style: 'numeric',
            isSynthetic: Boolean(part.isSyntheticLedger)
          })
        );
        const modeLabel = part.paymentMethod === 'BANK_TRANSFER' ? 'BANK' : (part.paymentMethod || 'CASH');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.3);
        doc.setTextColor(...BRAND_PRIMARY);
        doc.text(`Part ${pIdx + 1}`, sCols[1] + 2, y + 3.7);

        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...MUTED_STONE);
        doc.text(`${partDtStr} (${modeLabel})`, sCols[2] + 1.8, y + 3.7);
        doc.text(fmtRs(alloc.principalPortion || 0), sCols[5] - 1.5, y + 3.7, { align: 'right' });
        doc.text(fmtRs(alloc.interestPortion || 0), sCols[6] - 1.5, y + 3.7, { align: 'right' });
        doc.text(fmtRs(alloc.savingsPortion || 0), sCols[7] - 1.5, y + 3.7, { align: 'right' });
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...EMERALD_TEXT);
        doc.text(fmtRs(alloc.amount || part.amount || 0), sCols[8] - 1.5, y + 3.7, { align: 'right' });
        doc.setTextColor(...BRAND_PRIMARY);
        doc.text('PARTIAL SPLIT', (sCols[9] + sCols[10]) / 2, y + 3.7, { align: 'center' });

        y += pH;
      });
    }
  });

  if (sortedInsts.length > 0) {
    ensureSpace(7, drawScheduleHeader);
    const sTotH = 6.6;
    doc.setFillColor(...HEADER_SUB_BAR);
    doc.setDrawColor(...BORDER_TAN);
    doc.setLineWidth(0.3);
    doc.rect(marginX, y, contentWidth, sTotH, 'FD');
    drawVerticalDividers(sCols, y, sTotH, BORDER_TAN);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.9);
    doc.setTextColor(...BRAND_PRIMARY);
    doc.text('SCHEDULE TOTAL', sCols[2] + 1.8, y + 4.5);
    doc.setTextColor(...DARK_STONE);
    doc.text(fmtRs(sumExp), sCols[4] - 1.5, y + 4.5, { align: 'right' });
    doc.text(fmtRs(sumPrin), sCols[5] - 1.5, y + 4.5, { align: 'right' });
    doc.text(fmtRs(sumInt), sCols[6] - 1.5, y + 4.5, { align: 'right' });
    doc.text(fmtRs(sumSav), sCols[7] - 1.5, y + 4.5, { align: 'right' });
    doc.setTextColor(...EMERALD_TEXT);
    doc.text(fmtRs(sumPaid), sCols[8] - 1.5, y + 4.5, { align: 'right' });
    doc.setTextColor(...(sumBal > 0 ? ROSE_TEXT : EMERALD_TEXT));
    doc.text(fmtRs(sumBal), sCols[9] - 1.5, y + 4.5, { align: 'right' });
    y += sTotH;
  }

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(...BORDER_TAN);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 10.5, marginX + contentWidth, pageHeight - 10.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(...MUTED_STONE);
    doc.text(
      `Vigo MFI — Computer Generated Account Statement (${formatShortLoanNumber(loan?.loanNumber || '')})`,
      marginX,
      pageHeight - 6
    );
    doc.setFont('helvetica', 'bold');
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 6, { align: 'right' });
  }

  return doc;
}
