import { jsPDF } from 'jspdf';
import { BranchCardConfig, formatCardGroupName } from './collectionCardConfig';
import { splitAiswaryaPulliRuns, splitAiswaryaSegments } from './tamilAiswarya';
import { formatGuardianDisplay } from './phoneValidation';

export interface CollectionCardPdfParams {
  loan: any;
  installments: any[];
  cardConfig: BranchCardConfig;
  showPaidDates: boolean;
  overrides: {
    guardianRelation?: string;
    guardianName: string;
    memberAddress: string;
    memberCount: string;
    centerName: string;
  };
  fileName: string;
}

const BLUE: [number, number, number] = [0, 51, 153]; // #003399
const MAROON: [number, number, number] = [128, 0, 0]; // #800000
const ORANGE: [number, number, number] = [196, 89, 17]; // #C45911
const PASSBOOK_BLUE: [number, number, number] = [0, 112, 192]; // #0070C0
const PHOTO_BLUE: [number, number, number] = [68, 114, 196]; // #4472C4
const BLACK: [number, number, number] = [0, 0, 0];
const SLATE: [number, number, number] = [30, 41, 59];

let cachedFontBase64: string | null = null;
let cachedLogoDataUrl: string | null = null;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function loadFontBase64(): Promise<string> {
  if (cachedFontBase64) return cachedFontBase64;
  const resp = await fetch('/fonts/tamil_aishwarya.ttf');
  if (!resp.ok) throw new Error('Could not load Tamil-Aiswarya font asset');
  const buf = await resp.arrayBuffer();
  cachedFontBase64 = arrayBufferToBase64(buf);
  return cachedFontBase64;
}

async function loadLogoPngDataUrl(): Promise<string | null> {
  if (cachedLogoDataUrl) return cachedLogoDataUrl;
  try {
    let resp = await fetch('/collection-card-logo.png');
    if (!resp.ok) resp = await fetch('/logo.png');
    if (!resp.ok) return null;
    const buf = await resp.arrayBuffer();
    cachedLogoDataUrl = `data:image/png;base64,${arrayBufferToBase64(buf)}`;
    return cachedLogoDataUrl;
  } catch {
    return null;
  }
}

export function formatPdfCardDate(val?: string | Date | null): string {
  if (!val) return '';
  const d = new Date(val);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

function getFrequencyTenureLine(loan: any): string {
  if (!loan) return '';
  if (String(loan.productType || '').toUpperCase() === 'MONTHLY') {
    return `MONTHLY  /  ${loan.tenureWeeks || 0} MONTHS`;
  }
  return `WEEKLY  /  ${loan.tenureWeeks || 0} WEEKS`;
}

function measureMixedWidth(doc: jsPDF, text: string, pt: number, bold: boolean): number {
  const segs = splitAiswaryaSegments(text);
  let total = 0;
  doc.setFontSize(pt);
  for (const seg of segs) {
    if (seg.isTamil) {
      doc.setFont('TamilAiswarya', 'normal');
    } else {
      doc.setFont('times', bold ? 'bold' : 'normal');
    }
    total += doc.getTextWidth(seg.text);
  }
  return total;
}

function drawMixedText(
  doc: jsPDF,
  text: string,
  x: number,
  y: number,
  pt: number,
  color: [number, number, number],
  opts: { bold?: boolean; align?: 'left' | 'center' | 'right'; underline?: boolean; strokeScale?: number } = {}
): number {
  const bold = Boolean(opts.bold);
  const align = opts.align || 'left';
  const totalW = measureMixedWidth(doc, text, pt, bold);

  let cursorX = x;
  if (align === 'center') cursorX = x - totalW / 2;
  else if (align === 'right') cursorX = x - totalW;

  const startX = cursorX;
  doc.setFontSize(pt);
  doc.setTextColor(color[0], color[1], color[2]);
  doc.setDrawColor(color[0], color[1], color[2]);

  const PT_TO_MM = 25.4 / 72;
  const segs = splitAiswaryaSegments(text);
  for (const seg of segs) {
    if (!seg.text) continue;
    if (seg.isTamil) {
      doc.setFont('TamilAiswarya', 'normal');
      const parts = splitAiswaryaPulliRuns(seg.text);
      for (const part of parts) {
        const drawX = part.pulliShiftEm ? cursorX + part.pulliShiftEm * pt * PT_TO_MM : cursorX;
        if (bold) {
          doc.setLineWidth(opts.strokeScale ?? pt * 0.013);
          doc.text(part.text, drawX, y, { renderingMode: 'fillThenStroke' });
        } else {
          doc.text(part.text, drawX, y);
        }
        cursorX += doc.getTextWidth(part.text);
      }
    } else {
      doc.setFont('times', bold ? 'bold' : 'normal');
      doc.text(seg.text, cursorX, y);
      cursorX += doc.getTextWidth(seg.text);
    }
  }

  if (opts.underline && totalW > 0) {
    doc.setLineWidth(Math.max(0.25, pt * 0.025));
    doc.line(startX, y + 1.0, startX + totalW, y + 1.0);
  }

  return totalW;
}

function wrapMixedText(doc: jsPDF, text: string, pt: number, maxWidthMm: number, bold = false): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (measureMixedWidth(doc, candidate, pt, bold) <= maxWidthMm) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

function drawFourStarBullet(doc: jsPDF, cx: number, cy: number, r: number, color: [number, number, number]) {
  doc.setFillColor(color[0], color[1], color[2]);
  // 4-point diamond/star matching Wingdings ❖
  const d = r * 0.48;
  // Top, Right, Bottom, Left petals using crisp lines/triangles
  doc.triangle(cx, cy - r, cx - d, cy - d * 0.3, cx + d, cy - d * 0.3, 'F');
  doc.triangle(cx, cy + r, cx - d, cy + d * 0.3, cx + d, cy + d * 0.3, 'F');
  doc.triangle(cx - r, cy, cx - d * 0.3, cy - d, cx - d * 0.3, cy + d, 'F');
  doc.triangle(cx + r, cy, cx + d * 0.3, cy - d, cx + d * 0.3, cy + d, 'F');
  doc.setFillColor(255, 255, 255);
  doc.circle(cx, cy, r * 0.2, 'F');
}

export async function generateCollectionCardVectorPdf(
  params: CollectionCardPdfParams,
  injected?: { fontBase64?: string; logoDataUrl?: string | null }
): Promise<jsPDF> {
  const [fontB64, logoData] = await Promise.all([
    injected?.fontBase64 ? Promise.resolve(injected.fontBase64) : loadFontBase64(),
    injected && 'logoDataUrl' in injected ? Promise.resolve(injected.logoDataUrl ?? null) : loadLogoPngDataUrl()
  ]);

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: [355.6, 215.9],
    compress: true
  });

  doc.addFileToVFS('tamil_aishwarya.ttf', fontB64);
  doc.addFont('tamil_aishwarya.ttf', 'TamilAiswarya', 'normal');

  const { loan, installments, cardConfig, showPaidDates, overrides } = params;
  const customer = loan.customerId || {};
  const group = loan.groupId || {};
  const OX = 5.3; // Center 325mm booklet symmetrically on US Legal Landscape (355.6mm x 215.9mm -> 15.3mm L/R margins)
  const TY = 10.45; // Symmetrical top & bottom margins (10.45mm top + 195mm box + 10.45mm bottom = 215.9mm)
  const BY = TY + 195; // 205.45mm bottom edge

  // ==================== PAGE 1: BACK COVER (LEFT) + FRONT COVER (RIGHT) ====================
  doc.setFillColor(255, 255, 255);
  doc.rect(0, 0, 355.6, 215.9, 'F');

  // --- LEFT BOX: BACK COVER (x=15.3..172.8, y=10.45..205.45, w=157.5, h=195) ---
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.28);
  doc.rect(10 + OX, TY, 157.5, 195);

  const leftCenter = 10 + OX + 157.5 / 2;
  drawMixedText(doc, cardConfig.aimTitle, leftCenter, TY + 8.2, 14, BLUE, { bold: true, align: 'center', underline: true });
  const aimLines = wrapMixedText(doc, cardConfig.aimText, 12, 145, false);
  let leftY = TY + 16.2;
  for (const ln of aimLines) {
    drawMixedText(doc, ln, leftCenter, leftY, 12, BLUE, { align: 'center' });
    leftY += 5.2;
  }

  const div1Y = Math.max(TY + 21.5, leftY - 0.5);
  doc.setDrawColor(BLUE[0], BLUE[1], BLUE[2]);
  doc.setLineWidth(0.28);
  doc.line(10 + OX, div1Y, 167.5 + OX, div1Y);

  drawMixedText(doc, cardConfig.pledgeTitle, leftCenter, div1Y + 7.2, 14, BLUE, { bold: true, align: 'center', underline: true });

  let curY = div1Y + 14.5;
  const bulletX = 16.2 + OX;
  const bulletTextX = 21.2 + OX;
  const bulletMaxW = 141;
  for (const item of cardConfig.pledgeItems) {
    drawFourStarBullet(doc, bulletX, curY - 1.3, 1.3, BLUE);
    const wrapped = wrapMixedText(doc, item, 12, bulletMaxW, false);
    for (const wLine of wrapped) {
      drawMixedText(doc, wLine, bulletTextX, curY, 12, BLUE);
      curY += 5.1;
    }
    curY += 2.6;
  }

  // Insurance bullet + 2 checkboxes matching docx exact proportions (5.3mm x 3.7mm)
  drawFourStarBullet(doc, bulletX, curY - 1.3, 1.3, BLUE);
  drawMixedText(doc, cardConfig.insuranceLabel, bulletTextX, curY, 12, BLUE);

  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.28);
  doc.rect(56 + OX, curY - 3.3, 5.3, 3.7);
  drawMixedText(doc, cardConfig.customerSignLabel, 63.5 + OX, curY, 12, BLUE);

  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.28);
  doc.rect(101.5 + OX, curY - 3.3, 5.3, 3.7);
  drawMixedText(doc, cardConfig.guarantorSignLabel, 109 + OX, curY, 12, BLUE);

  const div2Y = Math.max(curY + 5.5, TY + 108);
  doc.setDrawColor(BLUE[0], BLUE[1], BLUE[2]);
  doc.setLineWidth(0.3);
  doc.line(10 + OX, div2Y, 167.5 + OX, div2Y);

  drawMixedText(doc, cardConfig.rulesTitle, leftCenter, div2Y + 7.5, 14, BLUE, { bold: true, align: 'center', underline: true });

  curY = div2Y + 15.5;
  for (const item of cardConfig.rulesItems) {
    drawFourStarBullet(doc, bulletX, curY - 1.3, 1.3, BLUE);
    const wrapped = wrapMixedText(doc, item, 12, bulletMaxW, false);
    for (const wLine of wrapped) {
      drawMixedText(doc, wLine, bulletTextX, curY, 12, BLUE);
      curY += 5.4;
    }
    curY += 3.2;
  }

  // --- RIGHT BOX: FRONT COVER (x=182.8..340.3, y=10.45..205.45, w=157.5, h=195) ---
  const rx = 177.5 + OX;
  const rw = 157.5;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.28);
  doc.rect(rx, TY, rw, 195);

  // Top-right PHOTO box (46.2mm x 36mm at 3.5mm inset matching .docx)
  const photoX = rx + rw - 3.5 - 46.2; // 285.3
  const photoY = TY + 3.5;
  doc.setDrawColor(PHOTO_BLUE[0], PHOTO_BLUE[1], PHOTO_BLUE[2]);
  doc.setLineWidth(0.32);
  doc.rect(photoX, photoY, 46.2, 36);
  drawMixedText(doc, 'PHOTO', photoX + 23.1, photoY + 19.2, 10.5, SLATE, { align: 'center' });

  // Header Logo + Title + Address + Phone centered left of PHOTO box (centerX = rx + 58.5)
  const hdrCenterX = rx + 58.5;
  if (logoData) {
    doc.addImage(logoData, 'PNG', hdrCenterX - 14, TY + 1.8, 28, 18.6);
  }

  // அதிவீரா MFI (40pt Tamil + 16pt MFI)
  const orgW = measureMixedWidth(doc, cardConfig.orgTitle, 40, true);
  const mfiW = measureMixedWidth(doc, ' MFI', 16, true);
  const titleStartX = hdrCenterX - (orgW + mfiW) / 2;
  drawMixedText(doc, cardConfig.orgTitle, titleStartX, TY + 29.8, 40, MAROON, { bold: true, strokeScale: 0.52 });
  drawMixedText(doc, ' MFI', titleStartX + orgW, TY + 29.8, 16, MAROON, { bold: true });

  let hdrY = TY + 36.5;
  drawMixedText(doc, `${cardConfig.headOfficeLabel} : ${cardConfig.headOfficeValue}`, hdrCenterX, hdrY, 14, BLUE, { align: 'center' });
  hdrY += 5.1;

  const addrLineText = `${cardConfig.branchLabel} : ${cardConfig.branchAddress}`;
  const rawAddrLines = addrLineText.split('\n').map((s) => s.trim()).filter(Boolean);
  for (const rawLine of rawAddrLines) {
    for (const wrapped of wrapMixedText(doc, rawLine, 13, 102, false)) {
      drawMixedText(doc, wrapped, hdrCenterX, hdrY, 13, BLUE, { align: 'center' });
      hdrY += 4.9;
    }
  }
  hdrY += 0.6;
  drawMixedText(doc, `${cardConfig.phoneLabel} : ${cardConfig.phone}`, hdrCenterX, hdrY, 15.5, ORANGE, { bold: true, align: 'center', strokeScale: 0.22 });

  // Horizontal blue rule + LOAN PASS BOOK
  const frontRuleY = Math.max(hdrY + 2.8, TY + 57.5);
  doc.setDrawColor(BLUE[0], BLUE[1], BLUE[2]);
  doc.setLineWidth(0.28);
  doc.line(rx, frontRuleY, rx + rw, frontRuleY);

  drawMixedText(doc, cardConfig.bookletTitle, rx + rw / 2, frontRuleY + 6.5, 12, PASSBOOK_BLUE, {
    bold: true,
    align: 'center',
    underline: true
  });

  // 10 Member & Loan Fields (leaving ~26mm clean signing gap ABOVE bottom signatures matching docx!)
  const centerDisplay = overrides.centerName ?? formatCardGroupName(group.name || '');
  const memberNameDisplay = customer.name || loan.customerName || '';
  const guardianDisplay = formatGuardianDisplay(
    overrides.guardianName || customer.spouseName || customer.nomineeName || '',
    overrides.guardianRelation ?? (customer.guardianRelation || loan.guardianRelation || '')
  );
  const addressDisplay = overrides.memberAddress || customer.address || customer.area || '';
  const memberPhoneDisplay = customer.phone && customer.phone !== '-' ? customer.phone : '';
  const nomineePhoneDisplay = customer.nomineePhone && customer.nomineePhone !== '-' ? customer.nomineePhone : '';
  const loanDateDisplay = formatPdfCardDate(loan.disbursedDate || loan.loanDate || loan.createdAt);
  const loanAmountDisplay = `${Number(loan.principal ?? loan.principalAmount ?? 0).toLocaleString('en-IN')}/-`;
  const tenureDisplay = getFrequencyTenureLine(loan);
  const memberCountDisplay = overrides.memberCount || '01';

  const detailRows = [
    { label: 'மையத்தின் பெயர்', value: centerDisplay, bold: true },
    { label: 'உறுப்பினர் பெயர்', value: memberNameDisplay, bold: true },
    { label: 'கணவர் / தந்தை பெயர்', value: guardianDisplay, bold: false },
    { label: 'உறுப்பினர் முகவரி', value: addressDisplay, bold: false },
    { label: 'உறுப்பினர் தொலைபேசி எண்', value: memberPhoneDisplay, bold: true },
    { label: 'வாரிசு தொலைபேசி எண்', value: nomineePhoneDisplay, bold: true },
    { label: 'கடன் பெற்ற தேதி', value: loanDateDisplay, bold: false },
    { label: 'கடன் தொகை', value: loanAmountDisplay, bold: true },
    { label: 'தவணை முறை / தவணைக்காலம்', value: tenureDisplay, bold: false },
    { label: 'உறுப்பினர் எண்ணிக்கை', value: memberCountDisplay, bold: false }
  ];

  const sigY = BY - 7.5;
  const rowsStartY = frontRuleY + 14.5;
  const rowsEndY = BY - 33.5; // ~26mm signing space above bottom signatures!
  const rowStep = (rowsEndY - rowsStartY) / 9;

  const labelX = rx + 5; // 182.5
  const colonX = rx + 72.5; // 250.0 (ample breathing room after தவணை முறை / தவணைக்காலம்)
  const valueX = rx + 78; // 255.5

  detailRows.forEach((row, idx) => {
    const ry = rowsStartY + idx * rowStep;
    drawMixedText(doc, row.label, labelX, ry, 14, BLUE);
    drawMixedText(doc, ':', colonX, ry, 14, BLUE, { bold: true });
    const valLines = wrapMixedText(doc, row.value || '', 12, 74, row.bold);
    drawMixedText(doc, valLines[0] || '', valueX, ry, 12, BLUE, { bold: row.bold });
  });

  // Front cover bottom 3 signatures (with generous ~26mm space above to sign!)
  drawMixedText(doc, 'உறுப்பினர் கையொப்பம்', rx + 5.5, sigY, 13, BLUE);
  drawMixedText(doc, 'மைய தலைவி கையொப்பம்', rx + 77, sigY, 13, BLUE, { align: 'center' });
  drawMixedText(doc, 'மேலாளர் கையொப்பம்', rx + rw - 5.5, sigY, 13, BLUE, { align: 'right' });

  // ==================== PAGE 2: INSIDE REPAYMENT LEDGER (1-35 LEFT, 36-60 + FOOTER RIGHT) ====================
  doc.addPage([355.6, 215.9], 'landscape');
  doc.setFillColor(255, 255, 255);
  doc.rect(0, 0, 355.6, 215.9, 'F');

  const instMap = new Map<number, any>();
  for (const inst of installments || []) {
    instMap.set(Number(inst.installmentNumber), inst);
  }

  const drawLedgerHalf = (startX: number, colWidths: number[], rowStart: number, rowCount: number) => {
    const totalW = colWidths.reduce((a, b) => a + b, 0);
    const topY = TY;
    const hdrRow1 = 8.0;
    const hdrRow2 = 8.0;
    const hdrTotal = hdrRow1 + hdrRow2;
    const bodyStartY = topY + hdrTotal;
    const rowH = (BY - bodyStartY) / 35; // 5.114mm exact so 35 rows end cleanly at bottom margin BY

    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.25);

    // Header outer rect
    doc.rect(startX, topY, totalW, hdrTotal);

    // Vertical column dividers inside header
    let cx = startX;
    for (let i = 0; i < colWidths.length - 1; i++) {
      cx += colWidths[i];
      if (i >= 2 && i <= 4) {
        // Sub-columns under தொகை செலுத்தியது start at hdrRow1
        doc.line(cx, topY + hdrRow1, cx, topY + hdrTotal);
      } else {
        doc.line(cx, topY, cx, topY + hdrTotal);
      }
    }

    // Horizontal line inside header under தொகை செலுத்தியது (cols 2..5)
    const amtStartX = startX + colWidths[0] + colWidths[1];
    const amtWidth = colWidths[2] + colWidths[3] + colWidths[4] + colWidths[5];
    doc.line(amtStartX, topY + hdrRow1, amtStartX + amtWidth, topY + hdrRow1);

    // Header Labels (12pt bold TamilAiswarya)
    const c0Center = startX + colWidths[0] / 2;
    const c1Center = startX + colWidths[0] + colWidths[1] / 2;
    const c6Center = amtStartX + amtWidth + colWidths[6] / 2;

    drawMixedText(doc, 'வ.எண்', c0Center, topY + hdrTotal / 2 + 1.3, 12, BLACK, { bold: true, align: 'center', strokeScale: 0.16 });
    drawMixedText(doc, 'பணம்', c1Center, topY + 4.8, 12, BLACK, { bold: true, align: 'center', strokeScale: 0.16 });
    drawMixedText(doc, 'செலுத்திய', c1Center, topY + 9.4, 12, BLACK, { bold: true, align: 'center', strokeScale: 0.16 });
    drawMixedText(doc, 'தேதி', c1Center, topY + 14.0, 12, BLACK, { bold: true, align: 'center', strokeScale: 0.16 });
    drawMixedText(doc, 'தொகை செலுத்தியது', amtStartX + amtWidth / 2, topY + hdrRow1 / 2 + 1.3, 12, BLACK, { bold: true, align: 'center', strokeScale: 0.16 });
    drawMixedText(doc, 'கையொப்பம்', c6Center, topY + hdrTotal / 2 + 1.3, 12, BLACK, { bold: true, align: 'center', strokeScale: 0.16 });

    const subLabels = ['அசல்', 'வட்டி', 'சேமிப்பு', 'மொத்தம்'];
    let scx = amtStartX;
    for (let s = 0; s < 4; s++) {
      const w = colWidths[2 + s];
      drawMixedText(doc, subLabels[s], scx + w / 2, topY + hdrRow1 + hdrRow2 / 2 + 1.3, 12, BLACK, {
        bold: true,
        align: 'center',
        strokeScale: 0.16
      });
      scx += w;
    }

    // Body rows directly below header (no gap box)

    // Body rows
    const bodyH = rowCount * rowH;
    doc.rect(startX, bodyStartY, totalW, bodyH);

    // Vertical column lines in body
    cx = startX;
    for (let i = 0; i < colWidths.length - 1; i++) {
      cx += colWidths[i];
      doc.line(cx, bodyStartY, cx, bodyStartY + bodyH);
    }

    // Horizontal lines + cell data
    for (let r = 0; r < rowCount; r++) {
      const ry = bodyStartY + r * rowH;
      if (r > 0) {
        doc.line(startX, ry, startX + totalW, ry);
      }
      const num = rowStart + r;
      const inst = instMap.get(num);
      const textY = ry + rowH / 2 + 1.25;

      // S.No
      drawMixedText(doc, String(num), startX + colWidths[0] / 2, textY, 11.5, BLACK, { align: 'center' });

      if (inst) {
        if (showPaidDates && (inst.paidAmount > 0 || inst.status === 'PAID') && inst.paidDate) {
          drawMixedText(doc, formatPdfCardDate(inst.paidDate), startX + colWidths[0] + colWidths[1] / 2, textY, 9.5, BLACK, {
            align: 'center'
          });
        }
        let colX = startX + colWidths[0] + colWidths[1];
        const vals = [
          String(Number(inst.allocatedPrincipal ?? 0)),
          String(Number(inst.allocatedInterest ?? 0)),
          String(Number(inst.allocatedSavings ?? 0)),
          String(Number(inst.expectedAmount ?? 0))
        ];
        for (let k = 0; k < 4; k++) {
          const w = colWidths[2 + k];
          drawMixedText(doc, vals[k], colX + w / 2, textY, 11.5, BLACK, { align: 'center' });
          colX += w;
        }
      }
    }

    return { bodyEndY: bodyStartY + bodyH, totalW };
  };

  // Left half: Rows 1..35 (15.3mm..172.8mm)
  drawLedgerHalf(10 + OX, [15, 27.5, 15, 17.5, 17.5, 27.5, 37.5], 1, 35);

  // Right half: Rows 36..60 + Closing Sign-Off Box down to y=BY (182.8mm..340.3mm)
  const rightLedgerX = 177.5 + OX;
  const rightRes = drawLedgerHalf(rightLedgerX, [15, 30, 15, 17.5, 17.5, 27.5, 35], 36, 25);
  const footerTop = rightRes.bodyEndY;
  const footerH = BY - footerTop;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.25);
  doc.rect(rightLedgerX, footerTop, rightRes.totalW, footerH);

  const closedDateText =
    showPaidDates && (loan.status === 'CLOSED' || loan.status === 'SETTLED') && (loan.closedDate || loan.settledDate)
      ? formatPdfCardDate(loan.closedDate || loan.settledDate)
      : '';

  const closeLabel = 'கடன் தொகை முழுவதையும் செலுத்தி முடித்த நாள் :';
  drawMixedText(doc, closeLabel, 185 + OX, footerTop + 12, 12, BLACK);
  if (closedDateText) {
    const lblW = measureMixedWidth(doc, closeLabel, 12, false);
    drawMixedText(doc, closedDateText, 185 + OX + lblW + 3, footerTop + 12, 12, BLACK, { bold: true });
  }

  drawMixedText(doc, 'உறுப்பினர் கையொப்பம்', 188 + OX, BY - 7.5, 12, BLACK);
  drawMixedText(doc, 'மேலாளர் கையொப்பம்', 325 + OX, BY - 7.5, 12, BLACK, { align: 'right' });

  return doc;
}
