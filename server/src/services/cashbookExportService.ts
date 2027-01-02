import ExcelJS from 'exceljs';
import { formatShortGroupCode, formatShortLoanNumber } from '../utils/loanNumberSearch';
import { formatIstDateTime, formatIstTime } from '../utils/dateUtils';

interface CashbookExportData {
  branchName: string;
  branchCode: string;
  dateKey: string;
  ledger: {
    openingBalance: number;
    closingBalance: number;
    totalCredits: number;
    totalDebits: number;
    totalReceiptsSide: number;
    totalPaymentsSide: number;
    isTallied: boolean;
    credits: any[];
    debits: any[];
  };
  denomination: {
    notes500: number;
    notes200: number;
    notes100: number;
    notes50: number;
    notes20: number;
    notes10: number;
    coins: number;
    sbAcc: number;
    caAcc: number;
    totalPhysicalCash: number;
    totalCounted: number;
    systemBalance: number;
    variance: number;
    isTallied: boolean;
    vaultClosedAt?: Date | string | null;
    vaultClosedByName?: string;
    liveBranchCaBalance?: number;
    pendingStaffCaTotal?: number;
    postCloseVaultNet?: number;
    afterAnyCloseTotal?: number;
    isPastDate?: boolean;
    notes?: string;
    unapprovedStaffSessions?: Array<{
      staffName: string;
      sessionNumber: number;
      label: string;
      amount: number;
      status: string;
    }>;
  };
  staffHandovers?: any[];
  payments: any[];
  carriedInPayments?: any[];
  collectionSummary?: {
    totalDayCollected: number;
    carriedInTotal: number;
    beforeCloseTotal: number;
    unapprovedRolloutTotal: number;
    afterAnyCloseTotal: number;
    directOfficeCaTotal: number;
    directOfficeCaCount: number;
  };
  disbursements: any[];
  expenses: any[];
  transfers?: any[];
  partnerTransactions: any[];
}

export async function generateCashbookExcel(data: CashbookExportData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'VIGO MFI Core Banking';
  wb.created = new Date();

  const {
    branchName,
    branchCode,
    dateKey,
    ledger,
    denomination,
    staffHandovers = [],
    payments,
    carriedInPayments = [],
    collectionSummary,
    disbursements,
    expenses,
    transfers = [],
    partnerTransactions
  } = data;

  const fontSans = { name: 'Calibri', family: 2 };
  const borderThin: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFDED3BE' } },
    left: { style: 'thin', color: { argb: 'FFDED3BE' } },
    bottom: { style: 'thin', color: { argb: 'FFDED3BE' } },
    right: { style: 'thin', color: { argb: 'FFDED3BE' } }
  };

  // =========================================================================
  // SHEET 1: Cashbook & Vault Tally
  // =========================================================================
  const ws1 = wb.addWorksheet('Cashbook & Vault Tally', {
    views: [{ showGridLines: true }]
  });

  ws1.columns = [
    { key: 'colA', width: 28 },
    { key: 'colB', width: 28 },
    { key: 'colC', width: 20 },
    { key: 'colD', width: 28 },
    { key: 'colE', width: 28 },
    { key: 'colF', width: 20 }
  ];

  // 1. Title Banner
  ws1.mergeCells('A1:F2');
  const titleCell = ws1.getCell('A1');
  titleCell.value = 'VIGO MICRO FINANCE — DAILY CASHBOOK & VAULT TALLY';
  titleCell.font = { ...fontSans, size: 14, bold: true, color: { argb: 'FFECC26A' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F6337' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'center' };

  const totalReceipts = Number(ledger.totalReceiptsSide ?? (ledger.openingBalance + ledger.totalCredits));
  const totalPayments = Number(ledger.totalPaymentsSide ?? (ledger.totalDebits + ledger.closingBalance));
  const ledgerDiff = Math.round(totalReceipts - totalPayments);
  const ledgerBalanced = ledgerDiff === 0;

  ws1.mergeCells('A3:F3');
  const subTitleCell = ws1.getCell('A3');
  subTitleCell.value = `Branch: ${branchName} (${branchCode})   |   Route Date: ${dateKey}${denomination.isPastDate ? ' (LOCKED PAST DATE)' : ''}   |   Status: ${ledgerBalanced ? 'Double-Entry Balanced' : `Unbalanced Variance (₹${ledgerDiff.toLocaleString('en-IN')})`}   |   Exported: ${formatIstDateTime(new Date())}`;
  subTitleCell.font = { ...fontSans, size: 10, bold: true, color: { argb: 'FFF5E6D3' } };
  subTitleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF38251B' } };
  subTitleCell.alignment = { vertical: 'middle', horizontal: 'center' };

  // 2. Top 4 KPI Summary Cards (Rows 5-7)
  // Opening Balance
  ws1.mergeCells('A5:B5');
  ws1.getCell('A5').value = 'OPENING BALANCE';
  ws1.getCell('A5').font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF78716C' } };
  ws1.getCell('A5').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDFBF7' } };
  ws1.getCell('A5').alignment = { vertical: 'middle', horizontal: 'center' };

  ws1.mergeCells('A6:B6');
  ws1.getCell('A6').value = ledger.openingBalance;
  ws1.getCell('A6').numFmt = '₹#,##0';
  ws1.getCell('A6').font = { ...fontSans, size: 16, bold: true, color: { argb: 'FF1C1917' } };
  ws1.getCell('A6').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDFBF7' } };
  ws1.getCell('A6').alignment = { vertical: 'middle', horizontal: 'center' };

  ws1.mergeCells('A7:B7');
  ws1.getCell('A7').value = 'Brought forward from previous day';
  ws1.getCell('A7').font = { ...fontSans, size: 8, italic: true, color: { argb: 'FFA8A29E' } };
  ws1.getCell('A7').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDFBF7' } };
  ws1.getCell('A7').alignment = { vertical: 'middle', horizontal: 'center' };

  // Total Inflows
  ws1.getCell('C5').value = 'TOTAL INFLOWS (CREDITS)';
  ws1.getCell('C5').font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell('C5').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
  ws1.getCell('C5').alignment = { vertical: 'middle', horizontal: 'center' };

  ws1.getCell('C6').value = ledger.totalCredits;
  ws1.getCell('C6').numFmt = '₹#,##0';
  ws1.getCell('C6').font = { ...fontSans, size: 16, bold: true, color: { argb: 'FF047857' } };
  ws1.getCell('C6').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
  ws1.getCell('C6').alignment = { vertical: 'middle', horizontal: 'center' };

  ws1.getCell('C7').value = 'Collections & receipts';
  ws1.getCell('C7').font = { ...fontSans, size: 8, italic: true, color: { argb: 'FF059669' } };
  ws1.getCell('C7').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
  ws1.getCell('C7').alignment = { vertical: 'middle', horizontal: 'center' };

  // Total Outflows
  ws1.getCell('D5').value = 'TOTAL OUTFLOWS (DEBITS)';
  ws1.getCell('D5').font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF9F1239' } };
  ws1.getCell('D5').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1F2' } };
  ws1.getCell('D5').alignment = { vertical: 'middle', horizontal: 'center' };

  ws1.getCell('D6').value = ledger.totalDebits;
  ws1.getCell('D6').numFmt = '₹#,##0';
  ws1.getCell('D6').font = { ...fontSans, size: 16, bold: true, color: { argb: 'FFBE123C' } };
  ws1.getCell('D6').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1F2' } };
  ws1.getCell('D6').alignment = { vertical: 'middle', horizontal: 'center' };

  ws1.getCell('D7').value = 'Disbursements & expenses';
  ws1.getCell('D7').font = { ...fontSans, size: 8, italic: true, color: { argb: 'FFE11D48' } };
  ws1.getCell('D7').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1F2' } };
  ws1.getCell('D7').alignment = { vertical: 'middle', horizontal: 'center' };

  // Closing Balance
  ws1.mergeCells('E5:F5');
  ws1.getCell('E5').value = 'CLOSING CASH BALANCE';
  ws1.getCell('E5').font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF92400E' } };
  ws1.getCell('E5').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
  ws1.getCell('E5').alignment = { vertical: 'middle', horizontal: 'center' };

  ws1.mergeCells('E6:F6');
  ws1.getCell('E6').value = ledger.closingBalance;
  ws1.getCell('E6').numFmt = '₹#,##0';
  ws1.getCell('E6').font = { ...fontSans, size: 16, bold: true, color: { argb: 'FFB45309' } };
  ws1.getCell('E6').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
  ws1.getCell('E6').alignment = { vertical: 'middle', horizontal: 'center' };

  ws1.mergeCells('E7:F7');
  ws1.getCell('E7').value = 'Physical vault cash in safe';
  ws1.getCell('E7').font = { ...fontSans, size: 8, italic: true, color: { argb: 'FFD97706' } };
  ws1.getCell('E7').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
  ws1.getCell('E7').alignment = { vertical: 'middle', horizontal: 'center' };

  // Border outline for KPI row
  ['A5', 'B5', 'C5', 'D5', 'E5', 'F5', 'A6', 'B6', 'C6', 'D6', 'E6', 'F6', 'A7', 'B7', 'C7', 'D7', 'E7', 'F7'].forEach(addr => {
    ws1.getCell(addr).border = borderThin;
  });

  // 3. Double Entry Statement Banner (Row 9)
  ws1.mergeCells('A9:F9');
  const stmtHeader = ws1.getCell('A9');
  stmtHeader.value = `DAILY CASHBOOK STATEMENT — ${dateKey} (${branchName})   •   ${ledgerBalanced ? 'DOUBLE-ENTRY BALANCED' : `VARIANCE ₹${ledgerDiff.toLocaleString('en-IN')}`} (₹${totalReceipts.toLocaleString('en-IN')})`;
  stmtHeader.font = { ...fontSans, size: 10, bold: true, color: { argb: 'FFF5E6D3' } };
  stmtHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
  stmtHeader.alignment = { vertical: 'middle', horizontal: 'center' };

  // Column Headers (Row 11)
  // Receipts Side (A-C)
  ws1.mergeCells('A11:B11');
  ws1.getCell('A11').value = 'Receipts / Credits (Inflows)';
  ws1.getCell('A11').font = { ...fontSans, size: 10, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell('A11').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  ws1.getCell('A11').alignment = { vertical: 'middle', horizontal: 'left' };
  ws1.getCell('A11').border = borderThin;
  ws1.getCell('B11').border = borderThin;

  ws1.getCell('C11').value = 'Amount (₹)';
  ws1.getCell('C11').font = { ...fontSans, size: 10, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell('C11').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  ws1.getCell('C11').alignment = { vertical: 'middle', horizontal: 'right' };
  ws1.getCell('C11').border = borderThin;

  // Payments Side (D-F)
  ws1.mergeCells('D11:E11');
  ws1.getCell('D11').value = 'Payments / Debits (Outflows)';
  ws1.getCell('D11').font = { ...fontSans, size: 10, bold: true, color: { argb: 'FF9F1239' } };
  ws1.getCell('D11').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE4E6' } };
  ws1.getCell('D11').alignment = { vertical: 'middle', horizontal: 'left' };
  ws1.getCell('D11').border = borderThin;
  ws1.getCell('E11').border = borderThin;

  ws1.getCell('F11').value = 'Amount (₹)';
  ws1.getCell('F11').font = { ...fontSans, size: 10, bold: true, color: { argb: 'FF9F1239' } };
  ws1.getCell('F11').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE4E6' } };
  ws1.getCell('F11').alignment = { vertical: 'middle', horizontal: 'right' };
  ws1.getCell('F11').border = borderThin;

  // Rows of Receipts: Opening balance + credit line items (incl. Yesterday Carryover / Today Collections / Direct CA split)
  interface LedgerSideRow {
    label: string;
    sub: string;
    amount: number | string;
    isSubSplit?: boolean;
    fillColor?: string;
    textColor?: string;
  }
  const receiptRows: LedgerSideRow[] = [
    { label: 'OPENING BALANCE', sub: 'Brought forward cash in safe', amount: ledger.openingBalance }
  ];
  for (const c of (ledger.credits || [])) {
    const isRouteCollection = c.category === 'ROUTE_COLLECTION' || c.entityType === 'COLLECTION';
    const carriedAmt = Number(c.carriedOverFromPrevDayAmount || 0);
    const carriedCnt = Number(c.carriedOverFromPrevDayCount || 0);
    const directCaAmt = Number(c.directOfficeCaAmount || 0);
    const directCaCnt = Number(c.directOfficeCaCount || 0);
    const todayAmt = Number(c.todayCollectionsAmount ?? (c.amount || 0));
    const todayCnt = Number(c.todayCollectionsCount ?? 0);

    const vNoTag = c.vNo ? ` [${c.vNo}]` : '';
    const badges: string[] = [];
    if (isRouteCollection && carriedAmt > 0) badges.push(`Incl. ₹${carriedAmt.toLocaleString('en-IN')} Yesterday Carryover`);
    if (isRouteCollection && directCaAmt > 0) badges.push(`Direct Office CA: ₹${directCaAmt.toLocaleString('en-IN')} (${directCaCnt})`);
    const subParts = [c.details || c.category || '', ...badges].filter(Boolean);

    receiptRows.push({
      label: `${c.particulars || c.category || 'INFLOW'}${vNoTag}`,
      sub: subParts.join('  •  '),
      amount: c.amount || 0
    });

    if (isRouteCollection) {
      receiptRows.push({
        label: `  ↳ Yesterday After-Close / Unsubmitted (${carriedCnt} receipt${carriedCnt === 1 ? '' : 's'})`,
        sub: `Included inside total collection inflow above: ₹${carriedAmt.toLocaleString('en-IN')}`,
        amount: `Incl. ₹${carriedAmt.toLocaleString('en-IN')}`,
        isSubSplit: true,
        fillColor: 'FFFEF3C7',
        textColor: 'FF92400E'
      });
      receiptRows.push({
        label: `  ↳ Today Collections (${todayCnt} receipt${todayCnt === 1 ? '' : 's'})`,
        sub: `Settled on-date collections: ₹${todayAmt.toLocaleString('en-IN')}`,
        amount: `Incl. ₹${todayAmt.toLocaleString('en-IN')}`,
        isSubSplit: true,
        fillColor: 'FFECFDF5',
        textColor: 'FF065F46'
      });
      if (directCaCnt > 0) {
        receiptRows.push({
          label: `  ↳ Direct Office CA — No Staff Handover (${directCaCnt} receipt${directCaCnt === 1 ? '' : 's'})`,
          sub: `Direct bank receipts settled to Branch CA: ₹${directCaAmt.toLocaleString('en-IN')}`,
          amount: `Incl. ₹${directCaAmt.toLocaleString('en-IN')}`,
          isSubSplit: true,
          fillColor: 'FFDBEAFE',
          textColor: 'FF1E40AF'
        });
      }
    }
  }

  // Rows of Payments: debit line items + Closing balance
  const paymentRows: LedgerSideRow[] = [
    ...(ledger.debits || []).map((d: any) => ({
      label: `${d.particulars || d.category || 'OUTFLOW'}${d.vNo ? ` [${d.vNo}]` : ''}`,
      sub: d.details || d.category || '',
      amount: d.amount || 0
    })),
    { label: 'CLOSING BALANCE', sub: 'Physical cash in office vault / safe', amount: ledger.closingBalance }
  ];

  const maxRows = Math.max(receiptRows.length, paymentRows.length);
  let curRow = 12;

  for (let i = 0; i < maxRows; i++) {
    const rc = receiptRows[i];
    const pm = paymentRows[i];

    // Left Side (Receipts)
    if (rc) {
      ws1.mergeCells(`A${curRow}:B${curRow}`);
      ws1.getCell(`A${curRow}`).value = rc.sub ? `${rc.label}\n${rc.sub}` : rc.label;
      ws1.getCell(`A${curRow}`).font = {
        ...fontSans,
        size: rc.isSubSplit ? 8.5 : 9,
        italic: Boolean(rc.isSubSplit),
        bold: rc.label === 'OPENING BALANCE' || Boolean(rc.isSubSplit),
        color: rc.textColor ? { argb: rc.textColor } : undefined
      };
      ws1.getCell(`A${curRow}`).alignment = { vertical: 'middle', wrapText: true };
      if (rc.fillColor) {
        ws1.getCell(`A${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rc.fillColor } };
        ws1.getCell(`B${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rc.fillColor } };
        ws1.getCell(`C${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rc.fillColor } };
      }
      ws1.getCell(`A${curRow}`).border = borderThin;
      ws1.getCell(`B${curRow}`).border = borderThin;

      ws1.getCell(`C${curRow}`).value = rc.amount;
      if (typeof rc.amount === 'number') {
        ws1.getCell(`C${curRow}`).numFmt = '₹#,##0';
      }
      ws1.getCell(`C${curRow}`).font = {
        ...fontSans,
        size: rc.isSubSplit ? 9 : 10,
        bold: !rc.isSubSplit,
        italic: Boolean(rc.isSubSplit),
        color: { argb: rc.textColor || 'FF047857' }
      };
      ws1.getCell(`C${curRow}`).alignment = { vertical: 'middle', horizontal: 'right' };
      ws1.getCell(`C${curRow}`).border = borderThin;
    } else {
      ws1.mergeCells(`A${curRow}:B${curRow}`);
      ws1.getCell(`A${curRow}`).border = borderThin;
      ws1.getCell(`B${curRow}`).border = borderThin;
      ws1.getCell(`C${curRow}`).border = borderThin;
    }

    // Right Side (Payments)
    if (pm) {
      ws1.mergeCells(`D${curRow}:E${curRow}`);
      ws1.getCell(`D${curRow}`).value = pm.sub ? `${pm.label}\n${pm.sub}` : pm.label;
      ws1.getCell(`D${curRow}`).font = { ...fontSans, size: 9, bold: pm.label === 'CLOSING BALANCE' };
      ws1.getCell(`D${curRow}`).alignment = { vertical: 'middle', wrapText: true };
      ws1.getCell(`D${curRow}`).border = borderThin;
      ws1.getCell(`E${curRow}`).border = borderThin;

      ws1.getCell(`F${curRow}`).value = pm.amount;
      if (typeof pm.amount === 'number') {
        ws1.getCell(`F${curRow}`).numFmt = '₹#,##0';
      }
      ws1.getCell(`F${curRow}`).font = { ...fontSans, size: 10, bold: true, color: { argb: 'FFBE123C' } };
      ws1.getCell(`F${curRow}`).alignment = { vertical: 'middle', horizontal: 'right' };
      ws1.getCell(`F${curRow}`).border = borderThin;
    } else {
      ws1.mergeCells(`D${curRow}:E${curRow}`);
      ws1.getCell(`D${curRow}`).border = borderThin;
      ws1.getCell(`E${curRow}`).border = borderThin;
      ws1.getCell(`F${curRow}`).border = borderThin;
    }

    ws1.getRow(curRow).height = 26;
    curRow++;
  }

  // Total Summary Rows for Both Sides
  ws1.mergeCells(`A${curRow}:B${curRow}`);
  ws1.getCell(`A${curRow}`).value = 'TOTAL RECEIPTS SIDE (Opening + Inflows)';
  ws1.getCell(`A${curRow}`).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell(`A${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  ws1.getCell(`A${curRow}`).border = borderThin;
  ws1.getCell(`B${curRow}`).border = borderThin;

  ws1.getCell(`C${curRow}`).value = ledger.totalReceiptsSide;
  ws1.getCell(`C${curRow}`).numFmt = '₹#,##0';
  ws1.getCell(`C${curRow}`).font = { ...fontSans, size: 11, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell(`C${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  ws1.getCell(`C${curRow}`).alignment = { vertical: 'middle', horizontal: 'right' };
  ws1.getCell(`C${curRow}`).border = borderThin;

  ws1.mergeCells(`D${curRow}:E${curRow}`);
  ws1.getCell(`D${curRow}`).value = 'TOTAL PAYMENTS SIDE (Outflows + Closing)';
  ws1.getCell(`D${curRow}`).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF9F1239' } };
  ws1.getCell(`D${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE4E6' } };
  ws1.getCell(`D${curRow}`).border = borderThin;
  ws1.getCell(`E${curRow}`).border = borderThin;

  ws1.getCell(`F${curRow}`).value = ledger.totalPaymentsSide;
  ws1.getCell(`F${curRow}`).numFmt = '₹#,##0';
  ws1.getCell(`F${curRow}`).font = { ...fontSans, size: 11, bold: true, color: { argb: 'FF9F1239' } };
  ws1.getCell(`F${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE4E6' } };
  ws1.getCell(`F${curRow}`).alignment = { vertical: 'middle', horizontal: 'right' };
  ws1.getCell(`F${curRow}`).border = borderThin;

  curRow += 2; // Spacing

  // 4. Physical Vault Cash Denominations & Tally (Row curRow)
  ws1.mergeCells(`A${curRow}:F${curRow}`);
  const denomHeader = ws1.getCell(`A${curRow}`);
  denomHeader.value = 'PHYSICAL VAULT CASH DENOMINATIONS & DAILY TALLY';
  denomHeader.font = { ...fontSans, size: 11, bold: true, color: { argb: 'FFF5E6D3' } };
  denomHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
  denomHeader.alignment = { vertical: 'middle', horizontal: 'center' };
  curRow++;

  // Subheaders (Left: Denomination table A-C, Right: Tally verification D-F)
  ws1.getCell(`A${curRow}`).value = 'Currency Note / Coin';
  ws1.getCell(`A${curRow}`).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF78350F' } };
  ws1.getCell(`A${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
  ws1.getCell(`A${curRow}`).border = borderThin;

  ws1.getCell(`B${curRow}`).value = 'Count / Quantity';
  ws1.getCell(`B${curRow}`).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF78350F' } };
  ws1.getCell(`B${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
  ws1.getCell(`B${curRow}`).alignment = { horizontal: 'center' };
  ws1.getCell(`B${curRow}`).border = borderThin;

  ws1.getCell(`C${curRow}`).value = 'Subtotal (₹)';
  ws1.getCell(`C${curRow}`).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF78350F' } };
  ws1.getCell(`C${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
  ws1.getCell(`C${curRow}`).alignment = { horizontal: 'right' };
  ws1.getCell(`C${curRow}`).border = borderThin;

  ws1.mergeCells(`D${curRow}:F${curRow}`);
  ws1.getCell(`D${curRow}`).value = 'TALLY VERIFICATION & RECONCILIATION';
  ws1.getCell(`D${curRow}`).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF1E3A8A' } };
  ws1.getCell(`D${curRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } };
  ws1.getCell(`D${curRow}`).alignment = { horizontal: 'center' };
  ws1.getCell(`D${curRow}`).border = borderThin;
  ws1.getCell(`E${curRow}`).border = borderThin;
  ws1.getCell(`F${curRow}`).border = borderThin;
  curRow++;

  const startDenomRow = curRow;

  // Denomination Rows
  const denomRows = [
    { label: '₹500 Notes', count: denomination.notes500, val: denomination.notes500 * 500 },
    { label: '₹200 Notes', count: denomination.notes200, val: denomination.notes200 * 200 },
    { label: '₹100 Notes', count: denomination.notes100, val: denomination.notes100 * 100 },
    { label: '₹50 Notes', count: denomination.notes50, val: denomination.notes50 * 50 },
    { label: '₹20 Notes', count: denomination.notes20, val: denomination.notes20 * 20 },
    { label: '₹10 Notes', count: denomination.notes10, val: denomination.notes10 * 10 },
    { label: 'Coins (Total)', count: denomination.coins, val: denomination.coins }
  ];

  denomRows.forEach((r, idx) => {
    const rowNum = startDenomRow + idx;
    ws1.getCell(`A${rowNum}`).value = r.label;
    ws1.getCell(`A${rowNum}`).font = { ...fontSans, size: 9 };
    ws1.getCell(`A${rowNum}`).border = borderThin;

    ws1.getCell(`B${rowNum}`).value = r.count;
    ws1.getCell(`B${rowNum}`).alignment = { horizontal: 'center' };
    ws1.getCell(`B${rowNum}`).border = borderThin;

    ws1.getCell(`C${rowNum}`).value = r.val;
    ws1.getCell(`C${rowNum}`).numFmt = '₹#,##0';
    ws1.getCell(`C${rowNum}`).font = { ...fontSans, size: 9, bold: true };
    ws1.getCell(`C${rowNum}`).alignment = { horizontal: 'right' };
    ws1.getCell(`C${rowNum}`).border = borderThin;
  });

  // Tally Verification Lines on Right Side
  const sysBalLabel = denomination.postCloseVaultNet && denomination.vaultClosedAt
    ? 'System Balance (As of Vault Close)'
    : 'System Ledger Cash Balance';
  const tallyRows: Array<{ label: string; value: number | string; isBold: boolean; customColor?: string }> = [
    { label: 'Physical Vault Cash (Safe)', value: denomination.totalPhysicalCash, isBold: false },
    { label: 'Bank Accounts (SB + CA Balance)', value: denomination.sbAcc + denomination.caAcc, isBold: false },
    { label: 'Total Counted Cash & Accounts', value: denomination.totalCounted, isBold: true },
    { label: sysBalLabel, value: denomination.systemBalance, isBold: true },
    {
      label: 'Variance / Difference',
      value: denomination.variance,
      isBold: true,
      customColor: denomination.isTallied ? 'FF047857' : 'FFDC2626'
    }
  ];
  if (denomination.vaultClosedAt) {
    const closedTimeStr = formatIstTime(denomination.vaultClosedAt);
    tallyRows.push({
      label: 'Vault Denomination Closed',
      value: `${closedTimeStr}${denomination.vaultClosedByName ? ` • ${denomination.vaultClosedByName}` : ''}`,
      isBold: true,
      customColor: 'FF065F46'
    });
  }
  if (Number(denomination.afterAnyCloseTotal || 0) > 0) {
    tallyRows.push({
      label: 'Collected After Close',
      value: Number(denomination.afterAnyCloseTotal || 0),
      isBold: true,
      customColor: 'FFB45309'
    });
  }

  tallyRows.forEach((tr, idx) => {
    const rowNum = startDenomRow + idx;
    ws1.mergeCells(`D${rowNum}:E${rowNum}`);
    ws1.getCell(`D${rowNum}`).value = tr.label;
    ws1.getCell(`D${rowNum}`).font = { ...fontSans, size: 9, bold: tr.isBold };
    ws1.getCell(`D${rowNum}`).border = borderThin;
    ws1.getCell(`E${rowNum}`).border = borderThin;

    ws1.getCell(`F${rowNum}`).value = tr.value;
    if (typeof tr.value === 'number') {
      ws1.getCell(`F${rowNum}`).numFmt = '₹#,##0';
    }
    ws1.getCell(`F${rowNum}`).font = {
      ...fontSans,
      size: 9,
      bold: tr.isBold,
      color: tr.customColor ? { argb: tr.customColor } : undefined
    };
    ws1.getCell(`F${rowNum}`).alignment = { horizontal: 'right' };
    ws1.getCell(`F${rowNum}`).border = borderThin;
  });

  // Tally Status Banner spanning D-F below verification rows
  const statusRowNum = startDenomRow + tallyRows.length;
  ws1.mergeCells(`D${statusRowNum}:F${statusRowNum + 1}`);
  const statusCell = ws1.getCell(`D${statusRowNum}`);
  if (denomination.isTallied) {
    statusCell.value = '✅ TALLIED (0 VARIANCE)\nPhysical counted vault cash and bank accounts perfectly match the system ledger balance.';
    statusCell.font = { ...fontSans, size: 10, bold: true, color: { argb: 'FF047857' } };
    statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECFDF5' } };
  } else {
    statusCell.value = `⚠️ VARIANCE DETECTED (₹${denomination.variance.toLocaleString('en-IN')})\nPhysical vault cash does not match system ledger.`;
    statusCell.font = { ...fontSans, size: 10, bold: true, color: { argb: 'FFDC2626' } };
    statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF2F2' } };
  }
  statusCell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  statusCell.border = borderThin;

  let rightPanelEndRow = statusRowNum + 1;
  const unapprovedList = denomination.unapprovedStaffSessions || [];
  const totalUnapprovedStaff = unapprovedList.reduce((s, x) => s + Number(x.amount || 0), 0);
  const isVaultClosed = Boolean(denomination.vaultClosedAt);
  const netVarExclUnapproved = isVaultClosed
    ? (denomination.variance > 0 ? Math.max(0, denomination.variance - totalUnapprovedStaff) : denomination.variance)
    : denomination.variance + totalUnapprovedStaff;
  const hasExactUnapprovedMatch =
    unapprovedList.length > 0 &&
    !denomination.isTallied &&
    ((!isVaultClosed && denomination.variance < 0 && Math.abs(denomination.variance + totalUnapprovedStaff) < 1) ||
      (isVaultClosed && denomination.variance > 0 && Math.abs(denomination.variance - totalUnapprovedStaff) < 1));

  if (!denomination.isTallied || unapprovedList.length > 0 || Boolean((denomination.notes || '').trim())) {
    rightPanelEndRow++;
    ws1.mergeCells(`D${rightPanelEndRow}:F${rightPanelEndRow}`);
    const expHdr = ws1.getCell(`D${rightPanelEndRow}`);
    expHdr.value = unapprovedList.length > 0
      ? `VARIANCE / UNAPPROVED STAFF BREAKDOWN (${unapprovedList.length} • ₹${totalUnapprovedStaff.toLocaleString('en-IN')})`
      : 'VARIANCE / HANDOVER REASON';
    expHdr.font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF92400E' } };
    expHdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
    expHdr.border = borderThin;
    ws1.getCell(`E${rightPanelEndRow}`).border = borderThin;
    ws1.getCell(`F${rightPanelEndRow}`).border = borderThin;

    for (const u of unapprovedList) {
      rightPanelEndRow++;
      ws1.mergeCells(`D${rightPanelEndRow}:E${rightPanelEndRow}`);
      ws1.getCell(`D${rightPanelEndRow}`).value = `${u.label} • ${u.status}`;
      ws1.getCell(`D${rightPanelEndRow}`).font = { ...fontSans, size: 8.5, bold: true, color: { argb: 'FFBE123C' } };
      ws1.getCell(`D${rightPanelEndRow}`).border = borderThin;
      ws1.getCell(`E${rightPanelEndRow}`).border = borderThin;
      ws1.getCell(`F${rightPanelEndRow}`).value = Number(u.amount || 0);
      ws1.getCell(`F${rightPanelEndRow}`).numFmt = '₹#,##0';
      ws1.getCell(`F${rightPanelEndRow}`).font = { ...fontSans, size: 8.5, bold: true };
      ws1.getCell(`F${rightPanelEndRow}`).alignment = { horizontal: 'right' };
      ws1.getCell(`F${rightPanelEndRow}`).border = borderThin;
    }

    if (unapprovedList.length > 0 && !denomination.isTallied && !isVaultClosed) {
      rightPanelEndRow++;
      ws1.mergeCells(`D${rightPanelEndRow}:E${rightPanelEndRow}`);
      ws1.getCell(`D${rightPanelEndRow}`).value = hasExactUnapprovedMatch
        ? 'Remaining Cash / Bank Difference'
        : 'Remaining Diff (excl. unapproved staff)';
      ws1.getCell(`D${rightPanelEndRow}`).font = { ...fontSans, size: 8.5, bold: true };
      ws1.getCell(`D${rightPanelEndRow}`).border = borderThin;
      ws1.getCell(`E${rightPanelEndRow}`).border = borderThin;
      ws1.getCell(`F${rightPanelEndRow}`).value = hasExactUnapprovedMatch
        ? '₹0 (Exact match to unapproved staff)'
        : `₹${Math.abs(netVarExclUnapproved).toLocaleString('en-IN')} ${netVarExclUnapproved < 0 ? 'lower' : 'higher'}`;
      ws1.getCell(`F${rightPanelEndRow}`).font = {
        ...fontSans,
        size: 8.5,
        bold: true,
        color: { argb: hasExactUnapprovedMatch ? 'FF047857' : 'FFBE123C' }
      };
      ws1.getCell(`F${rightPanelEndRow}`).alignment = { horizontal: 'right' };
      ws1.getCell(`F${rightPanelEndRow}`).border = borderThin;
    }

    const noteText = (denomination.notes || '').trim() ||
      (unapprovedList.length > 0
        ? `Unapproved staff handover(s): ${unapprovedList.map((u) => `${u.label} ₹${u.amount.toLocaleString('en-IN')} (${u.status})`).join(', ')}`
        : '');
    if (noteText) {
      rightPanelEndRow++;
      ws1.mergeCells(`D${rightPanelEndRow}:F${rightPanelEndRow}`);
      ws1.getCell(`D${rightPanelEndRow}`).value = `Reason / Note: ${noteText}`;
      ws1.getCell(`D${rightPanelEndRow}`).font = { ...fontSans, size: 8.5, italic: true, color: { argb: 'FF44403C' } };
      ws1.getCell(`D${rightPanelEndRow}`).alignment = { wrapText: true, vertical: 'middle' };
      ws1.getCell(`D${rightPanelEndRow}`).border = borderThin;
      ws1.getCell(`E${rightPanelEndRow}`).border = borderThin;
      ws1.getCell(`F${rightPanelEndRow}`).border = borderThin;
    }
  }

  // Add Vault Subtotal, SB Acc, CA Acc under Denominations (Left Side)
  const afterDenomRow = startDenomRow + denomRows.length;
  ws1.mergeCells(`A${afterDenomRow}:B${afterDenomRow}`);
  ws1.getCell(`A${afterDenomRow}`).value = 'SUBTOTAL: PHYSICAL VAULT CASH';
  ws1.getCell(`A${afterDenomRow}`).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell(`A${afterDenomRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  ws1.getCell(`A${afterDenomRow}`).border = borderThin;
  ws1.getCell(`B${afterDenomRow}`).border = borderThin;

  ws1.getCell(`C${afterDenomRow}`).value = denomination.totalPhysicalCash;
  ws1.getCell(`C${afterDenomRow}`).numFmt = '₹#,##0';
  ws1.getCell(`C${afterDenomRow}`).font = { ...fontSans, size: 10, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell(`C${afterDenomRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  ws1.getCell(`C${afterDenomRow}`).alignment = { horizontal: 'right' };
  ws1.getCell(`C${afterDenomRow}`).border = borderThin;

  // SB Acc
  const sbRow = afterDenomRow + 1;
  ws1.mergeCells(`A${sbRow}:B${sbRow}`);
  ws1.getCell(`A${sbRow}`).value = 'SB Acc (Bank Savings Receipts)';
  ws1.getCell(`A${sbRow}`).font = { ...fontSans, size: 9 };
  ws1.getCell(`A${sbRow}`).border = borderThin;
  ws1.getCell(`B${sbRow}`).border = borderThin;

  ws1.getCell(`C${sbRow}`).value = denomination.sbAcc;
  ws1.getCell(`C${sbRow}`).numFmt = '₹#,##0';
  ws1.getCell(`C${sbRow}`).font = { ...fontSans, size: 9, bold: true };
  ws1.getCell(`C${sbRow}`).alignment = { horizontal: 'right' };
  ws1.getCell(`C${sbRow}`).border = borderThin;

  // CA Acc
  const caRow = afterDenomRow + 2;
  ws1.mergeCells(`A${caRow}:B${caRow}`);
  const caNotes: string[] = [];
  if (denomination.liveBranchCaBalance !== undefined) {
    caNotes.push(`Live Branch CA: ₹${Number(denomination.liveBranchCaBalance || 0).toLocaleString('en-IN')}`);
  }
  if (Number(denomination.pendingStaffCaTotal || 0) > 0) {
    caNotes.push(`Pending Staff CA: ₹${Number(denomination.pendingStaffCaTotal || 0).toLocaleString('en-IN')}`);
  }
  ws1.getCell(`A${caRow}`).value = caNotes.length > 0
    ? `CA Acc (Current Account Cash Balance) [${caNotes.join(' | ')}]`
    : 'CA Acc (Current Account Cash Balance)';
  ws1.getCell(`A${caRow}`).font = { ...fontSans, size: 9 };
  ws1.getCell(`A${caRow}`).border = borderThin;
  ws1.getCell(`B${caRow}`).border = borderThin;

  ws1.getCell(`C${caRow}`).value = denomination.caAcc;
  ws1.getCell(`C${caRow}`).numFmt = '₹#,##0';
  ws1.getCell(`C${caRow}`).font = { ...fontSans, size: 9, bold: true };
  ws1.getCell(`C${caRow}`).alignment = { horizontal: 'right' };
  ws1.getCell(`C${caRow}`).border = borderThin;

  const totalCountedRow = afterDenomRow + 3;
  const computedTotalCounted =
    (Number(denomination.totalPhysicalCash) || 0) +
    (Number(denomination.sbAcc) || 0) +
    (Number(denomination.caAcc) || 0);
  ws1.mergeCells(`A${totalCountedRow}:B${totalCountedRow}`);
  ws1.getCell(`A${totalCountedRow}`).value = 'TOTAL COUNTED (Physical Cash + SB + CA)';
  ws1.getCell(`A${totalCountedRow}`).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell(`A${totalCountedRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  ws1.getCell(`A${totalCountedRow}`).border = borderThin;
  ws1.getCell(`B${totalCountedRow}`).border = borderThin;

  ws1.getCell(`C${totalCountedRow}`).value = computedTotalCounted;
  ws1.getCell(`C${totalCountedRow}`).numFmt = '₹#,##0';
  ws1.getCell(`C${totalCountedRow}`).font = { ...fontSans, size: 10, bold: true, color: { argb: 'FF065F46' } };
  ws1.getCell(`C${totalCountedRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
  ws1.getCell(`C${totalCountedRow}`).alignment = { horizontal: 'right' };
  ws1.getCell(`C${totalCountedRow}`).border = borderThin;

  // Staff Handovers & Post-Close Collections Section (below Denomination Tally on Sheet 1)
  if (staffHandovers.length > 0) {
    let shRow = Math.max(totalCountedRow, rightPanelEndRow) + 2;
    ws1.mergeCells(`A${shRow}:F${shRow}`);
    const shBanner = ws1.getCell(`A${shRow}`);
    shBanner.value = `STAFF HANDOVERS (SESSION #1 & SESSION #2) — ${dateKey}`;
    shBanner.font = { ...fontSans, size: 11, bold: true, color: { argb: 'FFECC26A' } };
    shBanner.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F6337' } };
    shBanner.alignment = { vertical: 'middle', horizontal: 'center' };
    shRow++;

    ws1.getRow(shRow).values = [
      'Staff Name & Session',
      'Status & Timing',
      'Handover Due (₹)',
      'Breakdown / CA / Prior Post-Close',
      'Submitted By & Remarks',
      'Submitted Tally (₹)'
    ];
    for (let c = 1; c <= 6; c++) {
      const cell = ws1.getRow(shRow).getCell(c);
      cell.font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF14532D' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
      cell.alignment = { horizontal: c === 3 || c === 6 ? 'right' : 'left', vertical: 'middle' };
      cell.border = borderThin;
    }
    shRow++;

    for (const sh of staffHandovers) {
      const notes: string[] = [];
      if (Number(sh.savingsRefundDeduction || 0) > 0) {
        notes.push(`Gross ₹${Number(sh.grossTotal || 0).toLocaleString('en-IN')} − Savings Refund ₹${Number(sh.savingsRefundDeduction || 0).toLocaleString('en-IN')} = Net ₹${Number(sh.expectedTotal || 0).toLocaleString('en-IN')}`);
      }
      if (Number(sh.carriedForwardTotal || 0) > 0) {
        notes.push(`Includes Prior Post-Close: +₹${Number(sh.carriedForwardTotal).toLocaleString('en-IN')}`);
      }
      if (Number(sh.caExpected || 0) > 0 || Number(sh.caSubmitted || 0) > 0) {
        notes.push(`CA (${sh.approvalStatus === 'APPROVED' ? 'Approved CA' : 'Pending CA'}: ₹${Number(sh.caExpected || 0).toLocaleString('en-IN')} | Submitted CA: ₹${Number(sh.caSubmitted || 0).toLocaleString('en-IN')})`);
      }
      if (sh.sessionNumber === 2 && Number(sh.postCloseNextDayTotal || 0) > 0) {
        notes.push(`After-Close (Next Day): ₹${Number(sh.postCloseNextDayTotal).toLocaleString('en-IN')}`);
      }
      const statusDetail = sh.closedAt
        ? `${sh.approvalStatus} (Closed at ${formatIstTime(sh.closedAt)})`
        : sh.isPastDayLocked
        ? `${sh.approvalStatus} • Past Day Locked (Rolled forward to next day)`
        : String(sh.approvalStatus || 'PENDING');
      const byAndRem = [
        sh.submittedByName ? `Submitted by: ${sh.submittedByName}` : '',
        sh.remarks ? `Remarks: ${sh.remarks}` : ''
      ].filter(Boolean).join(' | ') || '-';

      const r = ws1.getRow(shRow);
      r.values = [
        `${sh.staffName} (Session #${sh.sessionNumber})`,
        statusDetail,
        Number(sh.expectedTotal || 0),
        notes.join(' ; ') || 'Standard Session',
        byAndRem,
        Number(sh.submittedTotal || 0)
      ];
      r.getCell(1).font = { ...fontSans, size: 9, bold: true };
      r.getCell(2).font = { ...fontSans, size: 9, bold: true, color: { argb: sh.approvalStatus === 'APPROVED' ? 'FF047857' : sh.approvalStatus === 'REJECTED' ? 'FFDC2626' : 'FFB45309' } };
      r.getCell(3).numFmt = '₹#,##0';
      r.getCell(3).font = { ...fontSans, size: 9, bold: true };
      r.getCell(3).alignment = { horizontal: 'right' };
      r.getCell(4).font = { ...fontSans, size: 8.5 };
      r.getCell(5).font = { ...fontSans, size: 8.5 };
      r.getCell(6).numFmt = '₹#,##0';
      r.getCell(6).font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF047857' } };
      r.getCell(6).alignment = { horizontal: 'right' };
      r.getCell(4).alignment = { wrapText: true, vertical: 'middle' };
      r.getCell(5).alignment = { wrapText: true, vertical: 'middle' };
      for (let c = 1; c <= 6; c++) r.getCell(c).border = borderThin;
      shRow++;
    }
  }

  // =========================================================================
  // CONDITIONAL DETAIL SHEETS (ONLY CREATED IF DATA EXISTS)
  // =========================================================================

  // Helper to format table headers
  const formatTableHeaders = (ws: ExcelJS.Worksheet, rowNum: number, colCount: number, bgColor = 'FF251B14') => {
    const row = ws.getRow(rowNum);
    row.height = 24;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.font = { ...fontSans, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgColor } };
      cell.alignment = { vertical: 'middle' };
      cell.border = borderThin;
    }
  };

  // -------------------------------------------------------------------------
  // SHEET 2: Collections & Audit Register (Same-Day + Prior Carryover)
  // -------------------------------------------------------------------------
  const allCollectionRows: Array<{ source: 'TODAY' | 'CARRIED_IN'; p: any }> = [
    ...(payments || []).map((p) => ({ source: 'TODAY' as const, p })),
    ...(carriedInPayments || []).map((p) => ({ source: 'CARRIED_IN' as const, p }))
  ];
  if (allCollectionRows.length > 0) {
    const wsColl = wb.addWorksheet(`Collections (${allCollectionRows.length})`, { views: [{ showGridLines: true }] });
    wsColl.columns = [
      { key: 'sno', width: 8 },
      { key: 'collectedAt', width: 22 },
      { key: 'receiptNumber', width: 22 },
      { key: 'loanNumber', width: 16 },
      { key: 'borrowerName', width: 26 },
      { key: 'phone', width: 14 },
      { key: 'group', width: 28 },
      { key: 'routeDay', width: 20 },
      { key: 'sessionOrigin', width: 22 },
      { key: 'denomStatus', width: 28 },
      { key: 'collector', width: 20 },
      { key: 'mode', width: 15 },
      { key: 'directCaRef', width: 24 },
      { key: 'remarks', width: 26 },
      { key: 'amount', width: 18 }
    ];

    wsColl.mergeCells('A1:O2');
    const h = wsColl.getCell('A1');
    h.value = `COLLECTED MONEY REGISTER — AFTER CLOSE & DENOMINATION AUDIT (${dateKey} • ${branchName})`;
    h.font = { ...fontSans, size: 12, bold: true, color: { argb: 'FFFBBF24' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };

    const cs = collectionSummary || {
      totalDayCollected: (payments || []).reduce((s, p) => s + Number(p.amount || 0), 0),
      carriedInTotal: (carriedInPayments || []).reduce((s, p) => s + Number(p.amount || 0), 0),
      beforeCloseTotal: (payments || []).filter((p) => !p.isAfterAnyClose && !p.unapprovedRolledOut).reduce((s, p) => s + Number(p.amount || 0), 0),
      unapprovedRolloutTotal: (payments || []).filter((p) => Boolean(p.unapprovedRolledOut)).reduce((s, p) => s + Number(p.amount || 0), 0),
      afterAnyCloseTotal: (payments || []).filter((p) => p.isAfterAnyClose).reduce((s, p) => s + Number(p.amount || 0), 0),
      directOfficeCaTotal: (payments || []).filter((p) => Boolean(p.directToOfficeCa)).reduce((s, p) => s + Number(p.amount || 0), 0),
      directOfficeCaCount: (payments || []).filter((p) => Boolean(p.directToOfficeCa)).length
    };
    const combinedAllDay = Number(cs.totalDayCollected || 0) + Number(cs.carriedInTotal || 0);
    wsColl.mergeCells('A3:O3');
    const stripCell = wsColl.getCell('A3');
    stripCell.value = [
      `All Day Collections: ₹${combinedAllDay.toLocaleString('en-IN')} (${allCollectionRows.length})`,
      `Same-Day Receipts: ₹${Number(cs.totalDayCollected || 0).toLocaleString('en-IN')} (${(payments || []).length})`,
      `From Prior Carryover: ₹${Number(cs.carriedInTotal || 0).toLocaleString('en-IN')} (${(carriedInPayments || []).length})`,
      `Before Close / Settled: ₹${Number(cs.beforeCloseTotal || 0).toLocaleString('en-IN')}`,
      `Direct Office CA: ₹${Number(cs.directOfficeCaTotal || 0).toLocaleString('en-IN')} (${cs.directOfficeCaCount})`,
      `After Close • Moved to Tomorrow: ₹${Number(cs.afterAnyCloseTotal || 0).toLocaleString('en-IN')}`,
      `Unapproved • Rolled Over: ₹${Number(cs.unapprovedRolloutTotal || 0).toLocaleString('en-IN')}`
    ].join('   |   ');
    stripCell.font = { ...fontSans, size: 9, bold: true, color: { argb: 'FF451A03' } };
    stripCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
    stripCell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    wsColl.getRow(3).height = 24;

    wsColl.getRow(5).values = [
      'S.No',
      'Date & Time (IST)',
      'Receipt #',
      'Loan Account',
      'Borrower Name',
      'Phone',
      'Group Name',
      'Route Day',
      'Session / Origin',
      'Denomination Status',
      'Collector Staff',
      'Mode',
      'Direct Office CA / Ref #',
      'Remarks',
      'Amount (₹)'
    ];
    formatTableHeaders(wsColl, 5, 15, 'FF251B14');

    let rIdx = 6;
    let totalSameDay = 0;
    let totalCarriedIn = 0;
    let totalSameDayCash = 0;
    let totalSameDayDigital = 0;
    allCollectionRows.forEach(({ source, p }, idx) => {
      const isCarried = source === 'CARRIED_IN' || p.sessionTag === 'CARRIED_IN' || p.isCarriedOverFromPrevDay;
      const collectedTs = formatIstDateTime(p.recordedAt || p.collectedAt || p.createdAt || p.paymentDate);
      const rDay = p.groupId?.collectionDay || p.groupId?.dayOfWeek || p.groupId?.meetingDay || p.collectionDay || '-';
      const dayLabel = p.isOffRoute ? `${rDay} • Off-Route` : rDay;
      const rawDateFrom = p.carriedFromDate
        ? new Date(`${p.carriedFromDate}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' })
        : 'Prev Day';
      const sessionOrigin = p.sessionTag === 'DIRECT_OFFICE_CA' || p.directToOfficeCa
        ? 'Direct Office CA'
        : isCarried
        ? `${rawDateFrom} • ${p.carryoverReason === 'UNAPPROVED_HANDOVER' ? 'Unapproved' : 'After Close'}`
        : p.sessionNumber === 2 || p.sessionTag === 'SESSION_2'
        ? 'Session #2'
        : 'Session #1';
      const denomStatus = p.afterVaultClose
        ? 'After Vault Close • Moved to Tomorrow'
        : p.sessionTag === 'POST_CLOSE' || (p.afterStaffClose && p.sessionTag !== 'SESSION_2')
        ? 'After Close • Moved to Tomorrow'
        : p.unapprovedRolledOut
        ? 'Unapproved • Moved to Next Day'
        : p.sessionTag === 'SESSION_2' && p.isAfterAnyClose
        ? 'In S2 Handover'
        : p.directToOfficeCa || p.sessionTag === 'DIRECT_OFFICE_CA'
        ? 'Settled to Branch CA'
        : 'In Denomination';
      const caLabel = p.directToOfficeCa
        ? `Direct Office CA${p.referenceNo ? ` (${p.referenceNo})` : ''}`
        : (p.referenceNo || '-');
      const amt = Number(p.amount || 0);
      if (isCarried) {
        totalCarriedIn += amt;
      } else {
        totalSameDay += amt;
        if ((p.paymentMethod || 'CASH').toUpperCase() === 'CASH') totalSameDayCash += amt;
        else totalSameDayDigital += amt;
      }

      const grpCodeDisp = formatShortGroupCode(p.groupId?.groupCode);
      const grpNameDisp = p.groupId?.name || p.groupName || '-';
      const r = wsColl.getRow(rIdx);
      r.values = [
        idx + 1,
        collectedTs,
        p.receiptNumber || '-',
        formatShortLoanNumber(p.loanId?.loanNumber || p.loanNumber) || '-',
        p.customerId?.name || p.customerName || '-',
        p.customerId?.phone || p.customerPhone || '-',
        grpCodeDisp ? `${grpNameDisp} (${grpCodeDisp})` : grpNameDisp,
        dayLabel,
        sessionOrigin,
        denomStatus,
        p.collectorName || p.staffName || p.collectorId?.name || (p as any).collectedBy?.name || 'Manager',
        p.paymentMethod || 'CASH',
        caLabel,
        p.remarks || '',
        amt
      ];
      r.getCell(1).alignment = { horizontal: 'center' };
      r.getCell(15).numFmt = '₹#,##0';
      r.getCell(15).font = { ...fontSans, bold: true, color: { argb: isCarried ? 'FF0369A1' : 'FF047857' } };
      if (isCarried) {
        for (let c = 1; c <= 15; c++) r.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F9FF' } };
      } else if (p.unapprovedRolledOut) {
        for (let c = 1; c <= 15; c++) r.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF1F2' } };
      } else if (p.isAfterAnyClose) {
        for (let c = 1; c <= 15; c++) r.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFBEB' } };
      }
      for (let c = 1; c <= 15; c++) r.getCell(c).border = borderThin;
      rIdx++;
    });

    // Total Row
    const totRow = wsColl.getRow(rIdx);
    totRow.values = [
      'TOTAL',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      `Same-Day: ₹${totalSameDay.toLocaleString('en-IN')} (Cash ₹${totalSameDayCash.toLocaleString('en-IN')} / Digital ₹${totalSameDayDigital.toLocaleString('en-IN')}) | Prior Carryover: ₹${totalCarriedIn.toLocaleString('en-IN')}`,
      totalSameDay + totalCarriedIn
    ];
    totRow.font = { ...fontSans, size: 10, bold: true };
    totRow.getCell(15).numFmt = '₹#,##0';
    totRow.getCell(15).font = { ...fontSans, size: 11, bold: true, color: { argb: 'FF047857' } };
    for (let c = 1; c <= 15; c++) {
      totRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
      totRow.getCell(c).border = borderThin;
    }
  }

  // -------------------------------------------------------------------------
  // SHEET 3: Disbursements (Group-Highlighted + Indented Members, Only if > 0)
  // -------------------------------------------------------------------------
  if (disbursements && disbursements.length > 0) {
    const wsDisb = wb.addWorksheet(`Disbursements (${disbursements.length})`, {
      views: [{ showGridLines: true }],
      properties: { outlineLevelRow: 1 }
    });
    wsDisb.columns = [
      { key: 'sno', width: 22 },
      { key: 'loanNumber', width: 22 },
      { key: 'borrowerName', width: 30 },
      { key: 'phone', width: 18 },
      { key: 'groupName', width: 28 },
      { key: 'principal', width: 16 },
      { key: 'docCharges', width: 16 },
      { key: 'payable', width: 18 },
      { key: 'status', width: 16 }
    ];

    wsDisb.mergeCells('A1:I2');
    const h = wsDisb.getCell('A1');
    h.value = `LOANS DISBURSED REGISTER (GROUP-WISE) — ${dateKey} (${branchName})`;
    h.font = { ...fontSans, size: 12, bold: true, color: { argb: 'FFFBBF24' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };

    wsDisb.getRow(4).values = [
      'Grp / S.No',
      'Account # / Members',
      'Group / Borrower Name',
      'Phone / Staff',
      'Group / Tenure',
      'Principal (₹)',
      'Doc Charge (₹)',
      'Payable (₹)',
      'Status'
    ];
    formatTableHeaders(wsDisb, 4, 9, 'FF251B14');

    const grpMap = new Map<string, { groupName: string; groupCode: string | number; staffName: string; principal: number; docCharges: number; payable: number; members: any[] }>();
    for (const d of disbursements) {
      const gKey = String(d.groupId?._id || d.groupId?.name || 'UNGROUPED');
      let g = grpMap.get(gKey);
      if (!g) {
        g = {
          groupName: d.groupId?.name || 'Ungrouped / Individual',
          groupCode: d.groupId?.groupCode ?? '',
          staffName: d.groupId?.staffName || d.assignedStaffName || '-',
          principal: 0,
          docCharges: 0,
          payable: 0,
          members: []
        };
        grpMap.set(gKey, g);
      }
      g.members.push(d);
      g.principal += Number(d.principal || 0);
      g.docCharges += Number(d.docCharges || 0);
      g.payable += Number(d.totalPayable || 0);
    }

    let rIdx = 5;
    let totPrincipal = 0;
    let totDocCharges = 0;
    let totPayable = 0;
    const grpList = Array.from(grpMap.values());

    grpList.forEach((g, gIdx) => {
      const gr = wsDisb.getRow(rIdx);
      gr.values = [
        `GRP ${gIdx + 1}`,
        `${g.members.length} ${g.members.length === 1 ? 'Member' : 'Members'}`,
        `${g.groupName}${formatShortGroupCode(g.groupCode) ? ` (${formatShortGroupCode(g.groupCode)})` : ''}`,
        `Staff: ${g.staffName}`,
        g.groupName,
        g.principal,
        g.docCharges,
        g.payable,
        'GROUP TOTAL'
      ];
      gr.getCell(1).alignment = { horizontal: 'center' };
      gr.getCell(6).numFmt = '₹#,##0';
      gr.getCell(7).numFmt = '₹#,##0';
      gr.getCell(8).numFmt = '₹#,##0';
      for (let c = 1; c <= 9; c++) {
        gr.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
        gr.getCell(c).font = { ...fontSans, bold: true, color: { argb: 'FF78350F' } };
        gr.getCell(c).border = borderThin;
      }
      rIdx++;

      g.members.forEach((d, mIdx) => {
        const isMon = String(d.repaymentFrequency || '').toUpperCase() === 'MONTHLY' || String(d.groupId?.collectionDay || '').toUpperCase() === 'MONTHLY';
        const tVal = Number(d.tenureWeeks || d.tenure || 0);
        const r = wsDisb.getRow(rIdx);
        r.outlineLevel = 1;
        r.values = [
          `  ↳ ${mIdx + 1}`,
          formatShortLoanNumber(d.loanNumber) || '-',
          `  ${d.customerId?.name || '-'}`,
          `${d.customerId?.phone || '-'}${d.assignedStaffId?.name || d.assignedStaffName ? ` (${d.assignedStaffId?.name || d.assignedStaffName})` : ''}`,
          tVal > 0 ? `${tVal}${isMon ? 'M' : 'W'}` : (d.groupId?.name || '-'),
          d.principal || 0,
          d.docCharges || 0,
          d.totalPayable || 0,
          String(d.status || 'ACTIVE') === 'BAD_DEBT' ? 'BAD DEBTS' : (d.status || 'ACTIVE')
        ];
        r.getCell(1).alignment = { horizontal: 'center' };
        r.getCell(6).numFmt = '₹#,##0';
        r.getCell(6).font = { ...fontSans, bold: true };
        r.getCell(7).numFmt = '₹#,##0';
        r.getCell(7).font = { ...fontSans, bold: true, color: { argb: 'FFD97706' } };
        r.getCell(8).numFmt = '₹#,##0';
        for (let c = 1; c <= 9; c++) r.getCell(c).border = borderThin;
        rIdx++;
      });

      totPrincipal += g.principal;
      totDocCharges += g.docCharges;
      totPayable += g.payable;
    });

    // Total Row
    const totRow = wsDisb.getRow(rIdx);
    totRow.values = ['TOTAL', '', `${grpList.length} Groups`, '', `${disbursements.length} Loans`, totPrincipal, totDocCharges, totPayable, ''];
    totRow.font = { ...fontSans, size: 10, bold: true };
    totRow.getCell(6).numFmt = '₹#,##0';
    totRow.getCell(7).numFmt = '₹#,##0';
    totRow.getCell(8).numFmt = '₹#,##0';
    for (let c = 1; c <= 9; c++) {
      totRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE68A' } };
      totRow.getCell(c).border = borderThin;
    }
  }

  // -------------------------------------------------------------------------
  // SHEET 4: Expenses (Only if expenses.length > 0)
  // -------------------------------------------------------------------------
  if (expenses && expenses.length > 0) {
    const wsExp = wb.addWorksheet(`Expenses (${expenses.length})`, { views: [{ showGridLines: true }] });
    wsExp.columns = [
      { key: 'sno', width: 8 },
      { key: 'dateTime', width: 20 },
      { key: 'voucherNumber', width: 18 },
      { key: 'type', width: 10 },
      { key: 'category', width: 24 },
      { key: 'description', width: 32 },
      { key: 'staffName', width: 22 },
      { key: 'mode', width: 14 },
      { key: 'status', width: 12 },
      { key: 'amount', width: 18 }
    ];

    wsExp.mergeCells('A1:J2');
    const h = wsExp.getCell('A1');
    h.value = `OPERATING EXPENSES REGISTER — ${dateKey} (${branchName})`;
    h.font = { ...fontSans, size: 12, bold: true, color: { argb: 'FFFBBF24' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };

    wsExp.getRow(4).values = [
      'S.No',
      'Date & Time (IST)',
      'Voucher / Ref #',
      'DR / CR',
      'Category',
      'Description / Purpose',
      'Claimed Staff / Beneficiary',
      'Payment Method',
      'Status',
      'Amount (₹)'
    ];
    formatTableHeaders(wsExp, 4, 10, 'FF251B14');

    let rIdx = 5;
    let totExp = 0;
    expenses.forEach((e, idx) => {
      const r = wsExp.getRow(rIdx);
      const vType = (e.amount || 0) < 0 ? 'CR' : (e.voucherType || 'DR');
      r.values = [
        idx + 1,
        formatIstDateTime(e.createdAt || e.expenseDate),
        e.voucherNumber || e.billRef || '-',
        vType,
        e.category || 'EXPENSE',
        e.description || '-',
        e.staffName || (e.staffId as any)?.name || e.paidTo || '-',
        e.paymentMethod || 'CASH',
        e.status || 'APPROVED',
        e.amount || 0
      ];
      r.getCell(1).alignment = { horizontal: 'center' };
      r.getCell(4).alignment = { horizontal: 'center' };
      r.getCell(10).numFmt = '₹#,##0';
      r.getCell(10).font = { ...fontSans, bold: true, color: { argb: (e.amount || 0) < 0 ? 'FF047857' : 'FFBE123C' } };
      for (let c = 1; c <= 10; c++) r.getCell(c).border = borderThin;
      totExp += e.amount || 0;
      rIdx++;
    });

    const totRow = wsExp.getRow(rIdx);
    totRow.values = ['TOTAL', '', '', '', '', '', '', '', `${expenses.length} Vouchers`, totExp];
    totRow.font = { ...fontSans, size: 10, bold: true };
    totRow.getCell(10).numFmt = '₹#,##0';
    totRow.getCell(10).font = { ...fontSans, size: 11, bold: true, color: { argb: 'FFBE123C' } };
    for (let c = 1; c <= 10; c++) {
      totRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE4E6' } };
      totRow.getCell(c).border = borderThin;
    }
  }

  // -------------------------------------------------------------------------
  // SHEET 5: Transfers (Only if transfers.length > 0)
  // -------------------------------------------------------------------------
  if (transfers && transfers.length > 0) {
    const wsTrf = wb.addWorksheet(`Transfers (${transfers.length})`, { views: [{ showGridLines: true }] });
    wsTrf.columns = [
      { key: 'sno', width: 8 },
      { key: 'transferNumber', width: 22 },
      { key: 'transferDate', width: 16 },
      { key: 'direction', width: 20 },
      { key: 'status', width: 14 },
      { key: 'sendingBranch', width: 26 },
      { key: 'receivingBranch', width: 26 },
      { key: 'accountType', width: 14 },
      { key: 'amount', width: 20 },
      { key: 'remarks', width: 44 }
    ];

    wsTrf.mergeCells('A1:J2');
    const h = wsTrf.getCell('A1');
    h.value = `BRANCH TRANSFERS REGISTER — ${dateKey} (${branchName})`;
    h.font = { ...fontSans, size: 12, bold: true, color: { argb: 'FFFBBF24' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };

    wsTrf.getRow(4).values = [
      'S.No',
      'Transfer Ref #',
      'Transfer Date',
      'Direction',
      'Status',
      'Sending Branch',
      'Receiving Branch',
      'Account',
      'Transfer Amount (₹)',
      'Purpose & Ledger Remarks'
    ];
    formatTableHeaders(wsTrf, 4, 10, 'FF251B14');

    let rIdx = 5;
    let totalTransferVolume = 0;
    let netTransferCash = 0;

    transfers.forEach((t, idx) => {
      const r = wsTrf.getRow(rIdx);
      const isOutgoing = t.isOutgoing;
      r.values = [
        idx + 1,
        t.transferNumber || '-',
        t.transferDate || dateKey,
        t.direction || (isOutgoing ? 'OUTGOING (OUT)' : 'INCOMING (IN)'),
        t.status || 'COMPLETED',
        t.sendingBranch || '-',
        t.receivingBranch || '-',
        t.accountType || 'CASH',
        isOutgoing ? -t.amount : t.amount,
        t.remarks || t.purpose || '-'
      ];
      r.getCell(1).alignment = { horizontal: 'center' };
      r.getCell(2).font = { ...fontSans, bold: true, color: { argb: 'FF0369A1' } };
      r.getCell(4).font = { ...fontSans, bold: true, color: { argb: !isOutgoing ? 'FF047857' : 'FFBE123C' } };
      r.getCell(5).font = { ...fontSans, bold: true };
      r.getCell(9).numFmt = '₹#,##0';
      r.getCell(9).font = { ...fontSans, bold: true, color: { argb: !isOutgoing ? 'FF047857' : 'FFBE123C' } };
      for (let c = 1; c <= 10; c++) r.getCell(c).border = borderThin;

      totalTransferVolume += t.amount || 0;
      netTransferCash += (!isOutgoing ? t.amount : -t.amount);
      rIdx++;
    });

    const totRow = wsTrf.getRow(rIdx);
    totRow.values = ['NET CASH FLOW', '', '', '', '', '', '', `${transfers.length} Transfers`, netTransferCash, `Total Volume: ₹${totalTransferVolume.toLocaleString('en-IN')}`];
    totRow.font = { ...fontSans, size: 10, bold: true };
    totRow.getCell(9).numFmt = '₹#,##0';
    totRow.getCell(9).font = {
      ...fontSans,
      size: 11,
      bold: true,
      color: { argb: netTransferCash >= 0 ? 'FF047857' : 'FFBE123C' }
    };
    for (let c = 1; c <= 10; c++) {
      totRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
      totRow.getCell(c).border = borderThin;
    }
  }

  // -------------------------------------------------------------------------
  // SHEET 6: Partner Cash (Only if partnerTransactions.length > 0)
  // -------------------------------------------------------------------------
  if (partnerTransactions && partnerTransactions.length > 0) {
    const wsPtr = wb.addWorksheet(`Partner Cash (${partnerTransactions.length})`, { views: [{ showGridLines: true }] });
    wsPtr.columns = [
      { key: 'sno', width: 8 },
      { key: 'vNo', width: 20 },
      { key: 'partnerName', width: 24 },
      { key: 'flow', width: 20 },
      { key: 'reason', width: 30 },
      { key: 'vault', width: 20 },
      { key: 'notes', width: 30 },
      { key: 'amount', width: 18 }
    ];

    wsPtr.mergeCells('A1:H2');
    const h = wsPtr.getCell('A1');
    h.value = `PARTNER CASH FLOW & CAPITAL ADJUSTMENTS — ${dateKey} (${branchName})`;
    h.font = { ...fontSans, size: 12, bold: true, color: { argb: 'FFFBBF24' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };

    wsPtr.getRow(4).values = [
      'S.No',
      'PTS / PTR #',
      'Partner / Owner Name',
      'Type / Flow',
      'Arrangement / Reason',
      'Branch Vault',
      'Notes / Purpose',
      'Cash Amount (₹)'
    ];
    formatTableHeaders(wsPtr, 4, 8, 'FF251B14');

    let rIdx = 5;
    let netPartnerCash = 0;
    partnerTransactions.forEach((t, idx) => {
      const r = wsPtr.getRow(rIdx);
      const isCredit = t.type === 'CREDIT';
      r.values = [
        idx + 1,
        t.vNo || '-',
        t.partnerName || 'Partner',
        isCredit ? '+ ADD CASH / INFLOW' : '- WITHDRAW / OUTFLOW',
        t.category || '-',
        branchName,
        t.details?.replace(/\[Partner:\s*[^\]]+\]\s*/, '') || t.particulars || '-',
        isCredit ? t.amount : -t.amount
      ];
      r.getCell(1).alignment = { horizontal: 'center' };
      r.getCell(4).font = { ...fontSans, bold: true, color: { argb: isCredit ? 'FF047857' : 'FFBE123C' } };
      r.getCell(8).numFmt = '₹#,##0';
      r.getCell(8).font = { ...fontSans, bold: true, color: { argb: isCredit ? 'FF047857' : 'FFBE123C' } };
      for (let c = 1; c <= 8; c++) r.getCell(c).border = borderThin;

      netPartnerCash += (isCredit ? t.amount : -t.amount);
      rIdx++;
    });

    const totRow = wsPtr.getRow(rIdx);
    totRow.values = ['NET CASH FLOW', '', '', '', '', '', `${partnerTransactions.length} Transactions`, netPartnerCash];
    totRow.font = { ...fontSans, size: 10, bold: true };
    totRow.getCell(8).numFmt = '₹#,##0';
    totRow.getCell(8).font = {
      ...fontSans,
      size: 11,
      bold: true,
      color: { argb: netPartnerCash >= 0 ? 'FF047857' : 'FFBE123C' }
    };
    for (let c = 1; c <= 8; c++) {
      totRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
      totRow.getCell(c).border = borderThin;
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

export async function generateTakeToCoverExcel(data: {
  branchLabel: string;
  entries: any[];
  totalAmount: number;
  totalCredit: number;
  totalDebit: number;
  search?: string;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Vigo MFI Core Banking';
  wb.created = new Date();

  const ws = wb.addWorksheet('Take to Cover', {
    views: [{ state: 'frozen', ySplit: 6 }]
  });

  const fontBase = { name: 'Segoe UI', size: 10 };
  const borderThin: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    left: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    bottom: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    right: { style: 'thin', color: { argb: 'FFD6D3D1' } }
  };

  ws.columns = [
    { width: 8 },
    { width: 14 },
    { width: 26 },
    { width: 26 },
    { width: 22 },
    { width: 14 },
    { width: 16 },
    { width: 44 },
    { width: 20 }
  ];

  ws.mergeCells('A1:I1');
  const titleCell = ws.getCell('A1');
  titleCell.value = `VIGO MFI — TAKE TO COVER REGISTER (${data.branchLabel})`;
  titleCell.font = { ...fontBase, size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14532D' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 28;

  ws.mergeCells('A2:I2');
  const subCell = ws.getCell('A2');
  subCell.value = `Exported: ${formatIstDateTime(new Date())} IST • Entries: ${data.entries.length}${data.search ? ` • Filter: "${data.search}"` : ''}`;
  subCell.font = { ...fontBase, size: 9, color: { argb: 'FF57534E' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  ws.getRow(4).values = [
    'IN (CREDIT):',
    data.totalCredit,
    'OUT (DEBIT):',
    -data.totalDebit,
    'NET TOTAL:',
    data.totalAmount,
    '',
    '',
    ''
  ];
  ws.getRow(4).font = { ...fontBase, bold: true };
  ws.getCell('B4').numFmt = '+₹#,##0;-₹#,##0;₹0';
  ws.getCell('B4').font = { ...fontBase, bold: true, color: { argb: 'FF047857' } };
  ws.getCell('D4').numFmt = '+₹#,##0;-₹#,##0;₹0';
  ws.getCell('D4').font = { ...fontBase, bold: true, color: { argb: 'FFBE123C' } };
  ws.getCell('F4').numFmt = '+₹#,##0;-₹#,##0;₹0';
  ws.getCell('F4').font = {
    ...fontBase,
    bold: true,
    color: { argb: data.totalAmount < 0 ? 'FFBE123C' : 'FF047857' }
  };

  const hdr = ws.getRow(6);
  hdr.values = ['S.No', 'Date', 'Customer Name', 'Group', 'Staff', 'Type', 'Amount (₹)', 'Remarks', 'Recorded By'];
  hdr.height = 22;
  hdr.font = { ...fontBase, bold: true, color: { argb: 'FF064E3B' } };
  for (let c = 1; c <= 9; c++) {
    hdr.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDF5EF' } };
    hdr.getCell(c).border = borderThin;
    hdr.getCell(c).alignment = { vertical: 'middle', horizontal: c === 7 ? 'right' : c === 1 || c === 6 ? 'center' : 'left' };
  }

  let rIdx = 7;
  data.entries.forEach((e: any, idx: number) => {
    const amt = Number(e.amount || 0);
    const isDebit = amt < 0;
    const dk = String(e.dateKey || '').split('T')[0];
    const [yy, mm, dd] = dk.split('-');
    const dispDate = yy && mm && dd ? `${dd}/${mm}/${yy}` : dk || '-';
    const r = ws.getRow(rIdx);
    r.values = [
      idx + 1,
      dispDate,
      e.customerName || '-',
      e.groupName || '-',
      e.staffName || '-',
      isDebit ? 'DEBIT (OUT)' : 'CREDIT (IN)',
      amt,
      e.remarks || '-',
      e.createdByName || '-'
    ];
    r.font = fontBase;
    r.getCell(1).alignment = { horizontal: 'center', vertical: 'top' };
    r.getCell(2).alignment = { horizontal: 'left', vertical: 'top' };
    r.getCell(3).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
    r.getCell(4).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
    r.getCell(5).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
    r.getCell(6).alignment = { horizontal: 'center', vertical: 'top' };
    r.getCell(6).font = { ...fontBase, bold: true, color: { argb: isDebit ? 'FFBE123C' : 'FF047857' } };
    r.getCell(7).numFmt = '+₹#,##0;-₹#,##0;₹0';
    r.getCell(7).alignment = { horizontal: 'right', vertical: 'top' };
    r.getCell(7).font = { ...fontBase, bold: true, color: { argb: isDebit ? 'FFBE123C' : 'FF047857' } };
    r.getCell(8).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
    r.getCell(9).alignment = { horizontal: 'left', vertical: 'top' };
    for (let c = 1; c <= 9; c++) r.getCell(c).border = borderThin;
    rIdx++;
  });

  const totRow = ws.getRow(rIdx);
  totRow.values = ['TOTAL', '', `${data.entries.length} Entries`, '', '', 'NET', data.totalAmount, `In: ₹${data.totalCredit.toLocaleString('en-IN')} | Out: -₹${data.totalDebit.toLocaleString('en-IN')}`, ''];
  totRow.font = { ...fontBase, bold: true };
  totRow.getCell(7).numFmt = '+₹#,##0;-₹#,##0;₹0';
  totRow.getCell(7).alignment = { horizontal: 'right', vertical: 'middle' };
  totRow.getCell(7).font = {
    ...fontBase,
    size: 11,
    bold: true,
    color: { argb: data.totalAmount < 0 ? 'FFBE123C' : 'FF047857' }
  };
  for (let c = 1; c <= 9; c++) {
    totRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
    totRow.getCell(c).border = borderThin;
  }

  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

export async function generateCashBankNotesExcel(data: {
  branchLabel: string;
  entries: any[];
  cashToBankTotal: number;
  bankToCashTotal: number;
  search?: string;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Vigo MFI Core Banking';
  wb.created = new Date();

  const ws = wb.addWorksheet('Cash-Bank Notes', {
    views: [{ state: 'frozen', ySplit: 6 }]
  });

  const fontBase = { name: 'Segoe UI', size: 10 };
  const borderThin: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    left: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    bottom: { style: 'thin', color: { argb: 'FFD6D3D1' } },
    right: { style: 'thin', color: { argb: 'FFD6D3D1' } }
  };

  ws.columns = [
    { width: 8 },
    { width: 14 },
    { width: 18 },
    { width: 16 },
    { width: 24 },
    { width: 22 },
    { width: 18 },
    { width: 18 },
    { width: 42 },
    { width: 20 }
  ];

  ws.mergeCells('A1:J1');
  const titleCell = ws.getCell('A1');
  titleCell.value = `VIGO MFI — CASH <-> BANK NOTES LOG (${data.branchLabel})`;
  titleCell.font = { ...fontBase, size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14532D' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 28;

  ws.mergeCells('A2:J2');
  const subCell = ws.getCell('A2');
  subCell.value = `Exported: ${formatIstDateTime(new Date())} IST • Unlinked Memo Register • Entries: ${data.entries.length}${data.search ? ` • Filter: "${data.search}"` : ''}`;
  subCell.font = { ...fontBase, size: 9, color: { argb: 'FF57534E' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  ws.getRow(4).values = [
    'CASH -> BANK:',
    data.cashToBankTotal,
    'BANK -> CASH:',
    data.bankToCashTotal,
    'NET DIFF:',
    data.bankToCashTotal - data.cashToBankTotal
  ];
  ws.getRow(4).font = { ...fontBase, bold: true };
  ['B4', 'D4', 'F4'].forEach((c) => {
    ws.getCell(c).numFmt = '₹#,##0';
  });

  const hdr = ws.getRow(6);
  hdr.values = ['S.No', 'Date', 'Direction', 'Amount (₹)', 'Bank / CA Account', 'Staff', 'Live Cash Bal (Entry)', 'Live Bank Bal (Entry)', 'Remarks', 'Recorded By'];
  hdr.height = 22;
  hdr.font = { ...fontBase, bold: true, color: { argb: 'FF064E3B' } };
  for (let c = 1; c <= 10; c++) {
    hdr.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDF5EF' } };
    hdr.getCell(c).border = borderThin;
    hdr.getCell(c).alignment = { vertical: 'middle', horizontal: [4, 7, 8].includes(c) ? 'right' : c === 1 || c === 3 ? 'center' : 'left' };
  }

  let rIdx = 7;
  data.entries.forEach((e: any, idx: number) => {
    const dk = String(e.dateKey || '').split('T')[0];
    const [yy, mm, dd] = dk.split('-');
    const dispDate = yy && mm && dd ? `${dd}/${mm}/${yy}` : dk || '-';
    const isC2B = e.direction === 'CASH_TO_BANK';
    const r = ws.getRow(rIdx);
    r.values = [
      idx + 1,
      dispDate,
      isC2B ? 'CASH -> BANK' : 'BANK -> CASH',
      Number(e.amount || 0),
      e.bankAccountLabel || 'Branch Bank / CA',
      e.staffName || '-',
      Number(e.liveCashBalanceAtEntry || 0),
      Number(e.liveBankBalanceAtEntry || 0),
      e.remarks || '-',
      e.createdByName || '-'
    ];
    r.font = fontBase;
    r.getCell(1).alignment = { horizontal: 'center', vertical: 'top' };
    r.getCell(3).alignment = { horizontal: 'center', vertical: 'top' };
    r.getCell(3).font = { ...fontBase, bold: true, color: { argb: isC2B ? 'FF1D4ED8' : 'FF047857' } };
    [4, 7, 8].forEach((col) => {
      r.getCell(col).numFmt = '₹#,##0';
      r.getCell(col).alignment = { horizontal: 'right', vertical: 'top' };
    });
    for (let c = 1; c <= 10; c++) r.getCell(c).border = borderThin;
    rIdx++;
  });

  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer);
}
