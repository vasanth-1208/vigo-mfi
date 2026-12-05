import ExcelJS from 'exceljs';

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
  };
  payments: any[];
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
    payments,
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
  subTitleCell.value = `Branch: ${branchName} (${branchCode})   |   Route Date: ${dateKey}   |   Status: ${ledgerBalanced ? 'Double-Entry Balanced' : `Unbalanced Variance (₹${ledgerDiff.toLocaleString('en-IN')})`}`;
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

  // Rows of Receipts: Opening balance + credit line items
  const receiptRows: { label: string; sub: string; amount: number }[] = [
    { label: 'OPENING BALANCE', sub: 'Brought forward cash in safe', amount: ledger.openingBalance },
    ...(ledger.credits || []).map((c: any) => ({
      label: c.particulars || c.category || 'INFLOW',
      sub: c.details || c.category || '',
      amount: c.amount || 0
    }))
  ];

  // Rows of Payments: debit line items + Closing balance
  const paymentRows: { label: string; sub: string; amount: number }[] = [
    ...(ledger.debits || []).map((d: any) => ({
      label: d.particulars || d.category || 'OUTFLOW',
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
      ws1.getCell(`A${curRow}`).value = `${rc.label}\n${rc.sub}`;
      ws1.getCell(`A${curRow}`).font = { ...fontSans, size: 9, bold: rc.label === 'OPENING BALANCE' };
      ws1.getCell(`A${curRow}`).alignment = { vertical: 'middle', wrapText: true };
      ws1.getCell(`A${curRow}`).border = borderThin;
      ws1.getCell(`B${curRow}`).border = borderThin;

      ws1.getCell(`C${curRow}`).value = rc.amount;
      ws1.getCell(`C${curRow}`).numFmt = '₹#,##0';
      ws1.getCell(`C${curRow}`).font = { ...fontSans, size: 10, bold: true, color: { argb: 'FF047857' } };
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
      ws1.getCell(`D${curRow}`).value = `${pm.label}\n${pm.sub}`;
      ws1.getCell(`D${curRow}`).font = { ...fontSans, size: 9, bold: pm.label === 'CLOSING BALANCE' };
      ws1.getCell(`D${curRow}`).alignment = { vertical: 'middle', wrapText: true };
      ws1.getCell(`D${curRow}`).border = borderThin;
      ws1.getCell(`E${curRow}`).border = borderThin;

      ws1.getCell(`F${curRow}`).value = pm.amount;
      ws1.getCell(`F${curRow}`).numFmt = '₹#,##0';
      ws1.getCell(`F${curRow}`).font = { ...fontSans, size: 10, bold: true, color: { argb: 'FFBE123C' } };
      ws1.getCell(`F${curRow}`).alignment = { vertical: 'middle', horizontal: 'right' };
      ws1.getCell(`F${curRow}`).border = borderThin;
    } else {
      ws1.mergeCells(`D${curRow}:E${curRow}`);
      ws1.getCell(`D${curRow}`).border = borderThin;
      ws1.getCell(`E${curRow}`).border = borderThin;
      ws1.getCell(`F${curRow}`).border = borderThin;
    }

    ws1.getRow(curRow).height = 24;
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
  const tallyRows = [
    { label: 'Physical Vault Cash (Safe)', value: denomination.totalPhysicalCash, isBold: false },
    { label: 'Bank Accounts (SB + CA Balance)', value: denomination.sbAcc + denomination.caAcc, isBold: false },
    { label: 'Total Counted Cash & Accounts', value: denomination.totalCounted, isBold: true },
    { label: 'System Ledger Cash Balance', value: denomination.systemBalance, isBold: true },
    {
      label: 'Variance / Difference',
      value: denomination.variance,
      isBold: true,
      customColor: denomination.isTallied ? 'FF047857' : 'FFDC2626'
    }
  ];

  tallyRows.forEach((tr, idx) => {
    const rowNum = startDenomRow + idx;
    ws1.mergeCells(`D${rowNum}:E${rowNum}`);
    ws1.getCell(`D${rowNum}`).value = tr.label;
    ws1.getCell(`D${rowNum}`).font = { ...fontSans, size: 9, bold: tr.isBold };
    ws1.getCell(`D${rowNum}`).border = borderThin;
    ws1.getCell(`E${rowNum}`).border = borderThin;

    ws1.getCell(`F${rowNum}`).value = tr.value;
    ws1.getCell(`F${rowNum}`).numFmt = '₹#,##0';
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
  ws1.getCell(`A${caRow}`).value = 'CA Acc (Current Account Cash Balance)';
  ws1.getCell(`A${caRow}`).font = { ...fontSans, size: 9 };
  ws1.getCell(`A${caRow}`).border = borderThin;
  ws1.getCell(`B${caRow}`).border = borderThin;

  ws1.getCell(`C${caRow}`).value = denomination.caAcc;
  ws1.getCell(`C${caRow}`).numFmt = '₹#,##0';
  ws1.getCell(`C${caRow}`).font = { ...fontSans, size: 9, bold: true };
  ws1.getCell(`C${caRow}`).alignment = { horizontal: 'right' };
  ws1.getCell(`C${caRow}`).border = borderThin;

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
  // SHEET 2: Collections (Only if payments.length > 0)
  // -------------------------------------------------------------------------
  if (payments && payments.length > 0) {
    const wsColl = wb.addWorksheet(`Collections (${payments.length})`, { views: [{ showGridLines: true }] });
    wsColl.columns = [
      { key: 'sno', width: 8 },
      { key: 'receiptNumber', width: 22 },
      { key: 'borrowerName', width: 28 },
      { key: 'phone', width: 16 },
      { key: 'group', width: 30 },
      { key: 'routeDay', width: 16 },
      { key: 'collector', width: 20 },
      { key: 'mode', width: 14 },
      { key: 'amount', width: 18 }
    ];

    wsColl.mergeCells('A1:I2');
    const h = wsColl.getCell('A1');
    h.value = `COLLECTIONS RECEIVED REGISTER — ${dateKey} (${branchName})`;
    h.font = { ...fontSans, size: 12, bold: true, color: { argb: 'FFFBBF24' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };

    wsColl.getRow(4).values = [
      'S.No',
      'Receipt #',
      'Borrower Name',
      'Phone',
      'Group Name',
      'Route Day',
      'Collector Staff',
      'Mode',
      'Amount (₹)'
    ];
    formatTableHeaders(wsColl, 4, 9, 'FF251B14');

    let rIdx = 5;
    let totalColl = 0;
    payments.forEach((p, idx) => {
      const r = wsColl.getRow(rIdx);
      r.values = [
        idx + 1,
        p.receiptNumber || '-',
        p.customerId?.name || '-',
        p.customerId?.phone || '-',
        p.groupId?.name || '-',
        p.groupId?.collectionDay || p.groupId?.dayOfWeek || p.groupId?.meetingDay || '-',
        p.collectorId?.name || (p as any).collectedBy?.name || 'Manager',
        p.paymentMethod || 'CASH',
        p.amount || 0
      ];
      r.getCell(1).alignment = { horizontal: 'center' };
      r.getCell(9).numFmt = '₹#,##0';
      r.getCell(9).font = { ...fontSans, bold: true, color: { argb: 'FF047857' } };
      for (let c = 1; c <= 9; c++) r.getCell(c).border = borderThin;
      totalColl += p.amount || 0;
      rIdx++;
    });

    // Total Row
    const totRow = wsColl.getRow(rIdx);
    totRow.values = ['TOTAL', '', '', '', '', '', '', `${payments.length} Collections`, totalColl];
    totRow.font = { ...fontSans, size: 10, bold: true };
    totRow.getCell(9).numFmt = '₹#,##0';
    totRow.getCell(9).font = { ...fontSans, size: 11, bold: true, color: { argb: 'FF047857' } };
    for (let c = 1; c <= 9; c++) {
      totRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
      totRow.getCell(c).border = borderThin;
    }
  }

  // -------------------------------------------------------------------------
  // SHEET 3: Disbursements (Only if disbursements.length > 0)
  // -------------------------------------------------------------------------
  if (disbursements && disbursements.length > 0) {
    const wsDisb = wb.addWorksheet(`Disbursements (${disbursements.length})`, { views: [{ showGridLines: true }] });
    wsDisb.columns = [
      { key: 'sno', width: 8 },
      { key: 'loanNumber', width: 25 },
      { key: 'borrowerName', width: 28 },
      { key: 'phone', width: 16 },
      { key: 'groupName', width: 28 },
      { key: 'principal', width: 18 },
      { key: 'docCharges', width: 18 },
      { key: 'payable', width: 18 },
      { key: 'status', width: 14 }
    ];

    wsDisb.mergeCells('A1:I2');
    const h = wsDisb.getCell('A1');
    h.value = `LOANS DISBURSED REGISTER — ${dateKey} (${branchName})`;
    h.font = { ...fontSans, size: 12, bold: true, color: { argb: 'FFFBBF24' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };

    wsDisb.getRow(4).values = [
      'S.No',
      'Account #',
      'Borrower Name',
      'Phone',
      'Group Name',
      'Principal (₹)',
      'Doc Charge (₹)',
      'Payable (₹)',
      'Status'
    ];
    formatTableHeaders(wsDisb, 4, 9, 'FF251B14');

    let rIdx = 5;
    let totPrincipal = 0;
    let totDocCharges = 0;
    let totPayable = 0;

    disbursements.forEach((d, idx) => {
      const r = wsDisb.getRow(rIdx);
      r.values = [
        idx + 1,
        d.loanNumber || '-',
        d.customerId?.name || '-',
        d.customerId?.phone || '-',
        d.groupId?.name || '-',
        d.principal || 0,
        d.docCharges || 0,
        d.totalPayable || 0,
        d.status || 'ACTIVE'
      ];
      r.getCell(1).alignment = { horizontal: 'center' };
      r.getCell(6).numFmt = '₹#,##0';
      r.getCell(6).font = { ...fontSans, bold: true };
      r.getCell(7).numFmt = '₹#,##0';
      r.getCell(7).font = { ...fontSans, bold: true, color: { argb: 'FFD97706' } };
      r.getCell(8).numFmt = '₹#,##0';
      for (let c = 1; c <= 9; c++) r.getCell(c).border = borderThin;

      totPrincipal += d.principal || 0;
      totDocCharges += d.docCharges || 0;
      totPayable += d.totalPayable || 0;
      rIdx++;
    });

    // Total Row
    const totRow = wsDisb.getRow(rIdx);
    totRow.values = ['TOTAL', '', '', '', `${disbursements.length} Loans`, totPrincipal, totDocCharges, totPayable, ''];
    totRow.font = { ...fontSans, size: 10, bold: true };
    totRow.getCell(6).numFmt = '₹#,##0';
    totRow.getCell(7).numFmt = '₹#,##0';
    totRow.getCell(8).numFmt = '₹#,##0';
    for (let c = 1; c <= 9; c++) {
      totRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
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
      { key: 'voucherNumber', width: 18 },
      { key: 'category', width: 26 },
      { key: 'description', width: 34 },
      { key: 'staffName', width: 22 },
      { key: 'mode', width: 14 },
      { key: 'amount', width: 18 }
    ];

    wsExp.mergeCells('A1:G2');
    const h = wsExp.getCell('A1');
    h.value = `OPERATING EXPENSES REGISTER — ${dateKey} (${branchName})`;
    h.font = { ...fontSans, size: 12, bold: true, color: { argb: 'FFFBBF24' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF251B14' } };
    h.alignment = { vertical: 'middle', horizontal: 'center' };

    wsExp.getRow(4).values = [
      'S.No',
      'Voucher / Ref #',
      'Category',
      'Description / Purpose',
      'Claimed Staff / Beneficiary',
      'Payment Method',
      'Amount (₹)'
    ];
    formatTableHeaders(wsExp, 4, 7, 'FF251B14');

    let rIdx = 5;
    let totExp = 0;
    expenses.forEach((e, idx) => {
      const r = wsExp.getRow(rIdx);
      r.values = [
        idx + 1,
        e.voucherNumber || e.billRef || '-',
        e.category || 'EXPENSE',
        e.description || '-',
        e.staffName || (e.staffId as any)?.name || e.paidTo || '-',
        e.paymentMethod || 'CASH',
        e.amount || 0
      ];
      r.getCell(1).alignment = { horizontal: 'center' };
      r.getCell(7).numFmt = '₹#,##0';
      r.getCell(7).font = { ...fontSans, bold: true, color: { argb: (e.amount || 0) < 0 ? 'FF047857' : 'FFBE123C' } };
      for (let c = 1; c <= 7; c++) r.getCell(c).border = borderThin;
      totExp += e.amount || 0;
      rIdx++;
    });

    const totRow = wsExp.getRow(rIdx);
    totRow.values = ['TOTAL', '', '', '', '', `${expenses.length} Vouchers`, totExp];
    totRow.font = { ...fontSans, size: 10, bold: true };
    totRow.getCell(7).numFmt = '₹#,##0';
    totRow.getCell(7).font = { ...fontSans, size: 11, bold: true, color: { argb: 'FFBE123C' } };
    for (let c = 1; c <= 7; c++) {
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
