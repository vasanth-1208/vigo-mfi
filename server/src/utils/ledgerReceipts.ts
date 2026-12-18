/**
 * Synthesizes non-persistent display receipt rows for historical paid installments
 * that were imported from branch ledgers without individual `Payment` documents,
 * so Repayment Collections tables show accurate installment dates & amounts
 * without altering Cashbook ledgers or daily snapshots.
 */
export function mergeLedgerReceipts(loan: any, installments: any[], rawPayments: any[]): any[] {
  const fallbackCollector =
    loan?.assignedStaffId?.name ||
    loan?.assignedStaffName ||
    loan?.groupId?.staffName ||
    'Branch Staff';

  const realPayments = (rawPayments || []).map((p: any) => {
    const obj = p && typeof p.toObject === 'function' ? p.toObject() : { ...p };
    if (!obj?.collectorId?.name && !obj?.collectorName) {
      obj.collectorName = fallbackCollector;
    }
    return obj;
  });

  const realTotal = realPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const instPaidTotal = (installments || []).reduce((sum, i) => sum + (Number(i.paidAmount) || 0), 0);

  if (instPaidTotal <= 0) {
    return realPayments;
  }

  // On closed/settled loans where real Payment docs already cover loan.totalPaid (e.g. closed without savings),
  // never fabricate synthetic cash receipts for the adjusted/uncollected installment gap.
  const isClosedOrSettled = ['CLOSED', 'SETTLED'].includes(String(loan?.status || '').toUpperCase());
  const loanTotalPaid = Number(loan?.totalPaid);
  if (isClosedOrSettled && Number.isFinite(loanTotalPaid) && realTotal >= loanTotalPaid - 0.01) {
    return realPayments;
  }

  // If unallocated real payments already cover all paid installments (e.g. legacy imported Payment rows), keep them as-is.
  const hasAnyAllocations = realPayments.some((p) => Array.isArray(p.allocations) && p.allocations.length > 0);
  if (!hasAnyAllocations && realTotal >= instPaidTotal) {
    return realPayments;
  }

  const instNumberById = new Map<string, number>();
  for (const inst of installments || []) {
    if (inst?._id) {
      instNumberById.set(String(inst._id), Number(inst.installmentNumber));
    }
  }

  const coveredByInst = new Map<number, number>();
  const earliestTouchPayTsByInst = new Map<number, number>();
  const recordTouchPayTs = (instNo: number, ts: number) => {
    if (!Number.isFinite(ts) || ts <= 0) return;
    const prev = earliestTouchPayTsByInst.get(instNo);
    if (prev === undefined || ts < prev) earliestTouchPayTsByInst.set(instNo, ts);
  };
  let unallocatedRealAmount = 0;
  let minUnallocatedPayTs = Number.POSITIVE_INFINITY;

  for (const p of realPayments) {
    const pTs = p?.paymentDate || p?.createdAt ? new Date(p.paymentDate || p.createdAt).getTime() : 0;
    const allocs = Array.isArray(p.allocations) ? p.allocations : [];
    if (allocs.length > 0) {
      let allocSum = 0;
      for (const a of allocs) {
        const instNo = Number(
          a.installmentNumber || (a.installmentId ? instNumberById.get(String(a.installmentId)) : 0)
        );
        const amt = Number(a.amount || 0);
        if (instNo > 0 && amt > 0) {
          coveredByInst.set(instNo, (coveredByInst.get(instNo) || 0) + amt);
          recordTouchPayTs(instNo, pTs);
          allocSum += amt;
        }
      }
      if (allocSum === 0 && (Number(p.amount) || 0) > 0) {
        unallocatedRealAmount += Number(p.amount) || 0;
        if (Number.isFinite(pTs) && pTs > 0 && pTs < minUnallocatedPayTs) minUnallocatedPayTs = pTs;
      }
    } else if ((Number(p.amount) || 0) > 0) {
      unallocatedRealAmount += Number(p.amount) || 0;
      if (Number.isFinite(pTs) && pTs > 0 && pTs < minUnallocatedPayTs) minUnallocatedPayTs = pTs;
    }
  }

  // Attribute any unallocated real payments from newest paid installment backwards so we never double-count.
  if (unallocatedRealAmount > 0) {
    const paidInstsDesc = [...(installments || [])]
      .filter((i) => (Number(i.paidAmount) || 0) > 0)
      .sort((a, b) => Number(b.installmentNumber) - Number(a.installmentNumber));

    for (const inst of paidInstsDesc) {
      if (unallocatedRealAmount <= 0) break;
      const instNo = Number(inst.installmentNumber);
      const already = coveredByInst.get(instNo) || 0;
      const paid = Number(inst.paidAmount) || 0;
      const uncovered = Math.max(0, paid - already);
      if (uncovered > 0) {
        const take = Math.min(uncovered, unallocatedRealAmount);
        coveredByInst.set(instNo, already + take);
        if (Number.isFinite(minUnallocatedPayTs)) recordTouchPayTs(instNo, minUnallocatedPayTs);
        unallocatedRealAmount = Math.round((unallocatedRealAmount - take) * 100) / 100;
      }
    }
  }

  const isMonthly =
    String(loan?.repaymentFrequency || '').toUpperCase() === 'MONTHLY' ||
    String(loan?.collectionDay || loan?.groupId?.collectionDay || '').toUpperCase() === 'MONTHLY';
  const unitLabel = isMonthly ? 'Month' : 'Week';
  const shortPrefix = isMonthly ? 'M' : 'W';

  const syntheticReceipts: any[] = [];
  for (const inst of installments || []) {
    const paidAmt = Number(inst.paidAmount) || 0;
    if (paidAmt <= 0) continue;

    const instNo = Number(inst.installmentNumber);
    const covered = coveredByInst.get(instNo) || 0;
    const remaining = Math.round((paidAmt - covered) * 100) / 100;
    if (remaining <= 0) continue;

    let payDate = inst.paidDate || inst.dueDate || loan?.loanDate || loan?.createdAt || new Date();
    const rawPaidTs = inst.paidDate ? new Date(inst.paidDate).getTime() : 0;
    const touchTs = earliestTouchPayTsByInst.get(instNo);
    // When a later real payment topped up an older Excel-imported partial installment, FIFO overwrote inst.paidDate to that later date.
    // Anchor the older synthetic partial strictly before the touching payment (its scheduled dueDate or loan start) so today's Reports stay exact.
    if (covered > 0 && touchTs !== undefined && (!rawPaidTs || rawPaidTs >= touchTs - 86400000)) {
      const dueTs = inst.dueDate ? new Date(inst.dueDate).getTime() : 0;
      if (dueTs > 0 && dueTs < touchTs) {
        payDate = inst.dueDate;
      } else {
        const loanStart = loan?.disbursedDate || loan?.loanDate || loan?.createdAt;
        const loanStartTs = loanStart ? new Date(loanStart).getTime() : 0;
        payDate = loanStartTs > 0 && loanStartTs < touchTs ? loanStart : new Date(touchTs - 86400000);
      }
    }
    const isDiscount = inst.status === 'DISCOUNT';
    const isWaived = inst.status === 'WAIVED';
    const method = isDiscount ? 'DISCOUNT' : 'CASH';
    const customRemark = typeof inst.remarks === 'string' ? inst.remarks.trim() : '';
    const hasCustomRemark = customRemark.length > 0 && customRemark !== 'Collected as per schedule';

    syntheticReceipts.push({
      _id: `ledger-${String(loan?._id || 'loan')}-w${instNo}`,
      loanId: loan?._id,
      customerId: loan?.customerId,
      groupId: loan?.groupId,
      paymentDate: payDate,
      createdAt: payDate,
      amount: remaining,
      paymentMethod: method,
      receiptNumber: `LEDGER-${shortPrefix}${instNo}`,
      collectorName: fallbackCollector,
      collectorId: null,
      remarks: hasCustomRemark
        ? customRemark
        : inst.status === 'PARTIAL'
          ? `Master Ledger Partial Collection (${unitLabel} ${instNo})`
          : isDiscount
            ? `Discount Applied (${unitLabel} ${instNo})`
            : isWaived
              ? `Waived (${unitLabel} ${instNo})`
              : `Master Ledger Collection (${unitLabel} ${instNo})`,
      isReversed: false,
      isSyntheticLedger: true,
    });
  }

  const combined = [...realPayments, ...syntheticReceipts];
  combined.sort((a, b) => {
    const tA = new Date(a.paymentDate || a.createdAt || 0).getTime();
    const tB = new Date(b.paymentDate || b.createdAt || 0).getTime();
    if (tB !== tA) return tB - tA;
    return String(b.receiptNumber || '').localeCompare(String(a.receiptNumber || ''), undefined, { numeric: true });
  });

  return combined;
}
