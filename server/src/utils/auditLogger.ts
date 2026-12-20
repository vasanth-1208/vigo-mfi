import { Request } from 'express';
import mongoose from 'mongoose';
import { AuditLog, AuditLogCategory, IAuditFieldChange } from '../models/AuditLog';
import { DeletedRecord } from '../models/DeletedRecord';
import { withTenant } from '../config/tenantContext';
import { getCachedActiveBranches } from './branchScope';

export interface AuditFieldSpec {
  field: string;
  label: string;
  type?: 'text' | 'currency' | 'date' | 'boolean' | 'number';
}

function toIstDateKeySafe(val: any): string {
  if (!val) return '';
  const dt = new Date(val);
  if (isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
}

export function formatAuditFieldValue(val: any, type: AuditFieldSpec['type'] = 'text'): string {
  if (val === null || val === undefined || val === '') return '—';
  if (type === 'boolean') return val ? 'Yes' : 'No';
  if (type === 'currency') {
    const num = Number(val);
    return Number.isFinite(num) ? `₹${num.toLocaleString('en-IN')}` : '—';
  }
  if (type === 'number') {
    const num = Number(val);
    return Number.isFinite(num) ? num.toLocaleString('en-IN') : '—';
  }
  if (type === 'date') {
    const dt = new Date(val);
    if (isNaN(dt.getTime())) return '—';
    return dt.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Kolkata'
    });
  }
  const str = typeof val === 'object' && val._id ? String(val.name || val._id) : String(val);
  const trimmed = str.trim();
  return trimmed || '—';
}

export function diffAuditFields(
  beforeObj: Record<string, any> | null | undefined,
  afterObj: Record<string, any> | null | undefined,
  specs: AuditFieldSpec[]
): IAuditFieldChange[] {
  const b = beforeObj || {};
  const a = afterObj || {};
  const changes: IAuditFieldChange[] = [];

  for (const spec of specs) {
    const rawBefore = b[spec.field];
    const rawAfter = a[spec.field];

    if (spec.type === 'currency' || spec.type === 'number') {
      const nb = rawBefore === undefined || rawBefore === null || rawBefore === '' ? null : Number(rawBefore);
      const na = rawAfter === undefined || rawAfter === null || rawAfter === '' ? null : Number(rawAfter);
      if (nb === na) continue;
    } else if (spec.type === 'date') {
      if (toIstDateKeySafe(rawBefore) === toIstDateKeySafe(rawAfter)) continue;
    } else if (spec.type === 'boolean') {
      if (Boolean(rawBefore) === Boolean(rawAfter)) continue;
    } else {
      const sb = rawBefore === undefined || rawBefore === null ? '' : String(typeof rawBefore === 'object' && rawBefore._id ? rawBefore._id : rawBefore).trim();
      const sa = rawAfter === undefined || rawAfter === null ? '' : String(typeof rawAfter === 'object' && rawAfter._id ? rawAfter._id : rawAfter).trim();
      if (sb === sa) continue;
    }

    const formattedBefore = formatAuditFieldValue(rawBefore, spec.type);
    const formattedAfter = formatAuditFieldValue(rawAfter, spec.type);
    if (formattedBefore === formattedAfter) continue;

    changes.push({
      field: spec.field,
      label: spec.label,
      from: formattedBefore,
      to: formattedAfter
    });
  }

  return changes;
}

export interface RecordDbAuditLogInput {
  branchId: any;
  logCategory: Exclude<AuditLogCategory, 'REVERSAL'>;
  actionType: string;
  entityType: string;
  recordId?: any;
  entityLabel?: string;
  req?: Request;
  fieldChanges?: IAuditFieldChange[];
  changesSummary?: string;
  reason?: string;
  amount?: number;
  loanId?: any;
  loanNumber?: string;
  receiptNumber?: string;
  paymentDate?: Date | null;
  paymentMethod?: string;
  collectorId?: any;
  collectorName?: string;
  customerId?: any;
  customerName?: string;
  customerCode?: string;
  customerPhone?: string;
  groupId?: any;
  groupName?: string;
  groupCode?: number | null;
}

export async function recordDbAuditLog(input: RecordDbAuditLogInput): Promise<void> {
  try {
    const branchIdStr = input.branchId ? String(input.branchId) : '';
    if (!branchIdStr || !mongoose.Types.ObjectId.isValid(branchIdStr)) return;

    const actorIdRaw = input.req?.user?.id ? String(input.req.user.id) : '';
    const actorId = actorIdRaw && mongoose.Types.ObjectId.isValid(actorIdRaw)
      ? new mongoose.Types.ObjectId(actorIdRaw)
      : null;
    const actorName = String(input.req?.user?.name || input.req?.user?.username || 'System').trim() || 'System';
    const actorRole = String(input.req?.user?.role || '').trim();

    let branchName = '';
    let branchCode = '';
    try {
      const branches = await getCachedActiveBranches();
      const matched = branches.find((b: any) => String(b._id) === branchIdStr);
      if (matched) {
        branchName = matched.name || '';
        branchCode = matched.code || '';
      }
    } catch {
      // Ignore branch lookup error
    }

    const fieldChanges = Array.isArray(input.fieldChanges) ? input.fieldChanges : [];
    const summaryText =
      (input.changesSummary && String(input.changesSummary).trim()) ||
      (fieldChanges.length > 0
        ? fieldChanges.map((c) => `${c.label}: ${c.from} → ${c.to}`).join(' • ')
        : `${input.actionType.replace(/_/g, ' ')}`);

    await withTenant(branchIdStr, () =>
      AuditLog.create({
        branchId: new mongoose.Types.ObjectId(branchIdStr),
        branchName,
        branchCode,
        logCategory: input.logCategory,
        actionType: input.actionType,
        entityType: input.entityType,
        recordId: input.recordId ? String(input.recordId) : '',
        entityLabel: input.entityLabel || '',
        receiptNumber: input.receiptNumber || '',
        loanId: input.loanId || null,
        loanNumber: input.loanNumber || '',
        amount: Number(input.amount || 0),
        paymentDate: input.paymentDate || null,
        paymentMethod: input.paymentMethod || '',
        requestedById: actorId,
        requestedByName: actorName,
        requestedByRole: actorRole,
        approvedById: actorId,
        approvedByName: actorName,
        approvedByRole: actorRole,
        collectorId: input.collectorId || null,
        collectorName: input.collectorName || '',
        customerId: input.customerId || null,
        customerName: input.customerName || '',
        customerCode: input.customerCode || '',
        customerPhone: input.customerPhone || '',
        groupId: input.groupId || null,
        groupName: input.groupName || '',
        groupCode: input.groupCode ?? null,
        installmentDetails: [],
        fieldChanges,
        changesSummary: summaryText,
        reason: input.reason || ''
      })
    );
  } catch (err) {
    console.error('[AuditLog] Failed to record DB audit log:', err);
  }
}

export interface ArchiveDeletedRecordInput {
  tenant?: string;
  branchId?: any;
  sourcePage: string;
  entityType: string;
  originalId?: any;
  recordLabel: string;
  req?: Request;
  amount?: number;
  reason?: string;
  summaryLines?: string[];
  snapshot?: any;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export async function archiveDeletedRecord(input: ArchiveDeletedRecordInput): Promise<void> {
  try {
    const branchIdStr = input.branchId ? String(input.branchId) : '';
    const validBranchObjId =
      branchIdStr && mongoose.Types.ObjectId.isValid(branchIdStr)
        ? new mongoose.Types.ObjectId(branchIdStr)
        : null;

    const actorIdRaw = input.req?.user?.id || input.req?.user?._id ? String(input.req.user.id || input.req.user._id) : '';
    const actorId =
      actorIdRaw && mongoose.Types.ObjectId.isValid(actorIdRaw)
        ? new mongoose.Types.ObjectId(actorIdRaw)
        : null;
    const actorName = String(input.req?.user?.name || input.req?.user?.username || 'Admin').trim() || 'Admin';
    const actorRole = String(input.req?.user?.role || '').trim();

    let branchName = 'Global / All Branches';
    let branchCode = 'ALL';
    if (branchIdStr) {
      try {
        const branches = await getCachedActiveBranches();
        const matched = branches.find((b: any) => String(b._id) === branchIdStr);
        if (matched) {
          branchName = matched.name || '';
          branchCode = matched.code || '';
        }
      } catch {
        // Ignore branch lookup error
      }
    }

    const plainSnap = input.snapshot?.toObject
      ? input.snapshot.toObject()
      : input.snapshot && typeof input.snapshot === 'object'
        ? JSON.parse(JSON.stringify(input.snapshot))
        : {};
    const now = new Date();
    const targetTenant = input.tenant !== undefined ? input.tenant : branchIdStr;

    await withTenant(targetTenant || '', () =>
      DeletedRecord.create({
        branchId: validBranchObjId,
        branchName,
        branchCode,
        sourcePage: input.sourcePage,
        entityType: input.entityType,
        originalId: input.originalId ? String(input.originalId) : '',
        recordLabel: String(input.recordLabel || input.entityType).trim(),
        amount: Number(input.amount || 0),
        deletedById: actorId,
        deletedByName: actorName,
        deletedByRole: actorRole,
        reason: String(input.reason || '').trim(),
        summaryLines: Array.isArray(input.summaryLines) ? input.summaryLines.filter(Boolean) : [],
        snapshot: plainSnap,
        deletedAt: now,
        expiresAt: new Date(now.getTime() + SEVEN_DAYS_MS)
      })
    );
  } catch (err) {
    console.error('[DeletedRecord] Failed to archive deleted record:', err);
  }
}
