import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface IAuditInstallmentDetail {
  installmentId?: mongoose.Types.ObjectId | null;
  installmentNumber?: number | null;
  dueDate?: Date | null;
  revertedAmount: number;
  principalPortion: number;
  interestPortion: number;
  savingsPortion: number;
  restoredStatus: string;
}

export type AuditLogCategory = 'REVERSAL' | 'MASTER_DB' | 'LEDGER';

export interface IAuditFieldChange {
  field: string;
  label: string;
  from: string;
  to: string;
}

export interface IAuditLog extends Document {
  branchId: mongoose.Types.ObjectId;
  branchName: string;
  branchCode: string;
  logCategory?: AuditLogCategory;
  actionType: string;
  entityType: string;
  recordId?: string;
  entityLabel?: string;
  receiptNumber?: string;
  loanId?: mongoose.Types.ObjectId | null;
  loanNumber?: string;
  amount: number;
  paymentDate?: Date | null;
  paymentMethod?: string;
  requestedById?: mongoose.Types.ObjectId | null;
  requestedByName: string;
  requestedByRole?: string;
  approvedById?: mongoose.Types.ObjectId | null;
  approvedByName: string;
  approvedByRole?: string;
  collectorId?: mongoose.Types.ObjectId | null;
  collectorName?: string;
  customerId?: mongoose.Types.ObjectId | null;
  customerName?: string;
  customerCode?: string;
  customerPhone?: string;
  groupId?: mongoose.Types.ObjectId | null;
  groupName?: string;
  groupCode?: number | null;
  installmentDetails: IAuditInstallmentDetail[];
  fieldChanges?: IAuditFieldChange[];
  changesSummary: string;
  reason?: string;
  deletionRequestId?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const AuditLogSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    branchName: { type: String, default: '' },
    branchCode: { type: String, default: '' },
    logCategory: { type: String, enum: ['REVERSAL', 'MASTER_DB', 'LEDGER'], default: 'REVERSAL', index: true },
    actionType: { type: String, required: true, default: 'COLLECTION_DELETED', index: true },
    entityType: { type: String, required: true, default: 'PAYMENT' },
    recordId: { type: String, default: '' },
    entityLabel: { type: String, default: '' },
    receiptNumber: { type: String, default: '' },
    loanId: { type: Schema.Types.ObjectId, ref: 'Loan', default: null },
    loanNumber: { type: String, default: '' },
    amount: { type: Number, default: 0 },
    paymentDate: { type: Date, default: null },
    paymentMethod: { type: String, default: '' },
    requestedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    requestedByName: { type: String, required: true },
    requestedByRole: { type: String, default: '' },
    approvedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedByName: { type: String, required: true },
    approvedByRole: { type: String, default: '' },
    collectorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    collectorName: { type: String, default: '' },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', default: null },
    customerName: { type: String, default: '' },
    customerCode: { type: String, default: '' },
    customerPhone: { type: String, default: '' },
    groupId: { type: Schema.Types.ObjectId, ref: 'Group', default: null },
    groupName: { type: String, default: '' },
    groupCode: { type: Number, default: null },
    installmentDetails: [
      {
        installmentId: { type: Schema.Types.ObjectId, default: null },
        installmentNumber: { type: Number, default: null },
        dueDate: { type: Date, default: null },
        revertedAmount: { type: Number, default: 0 },
        principalPortion: { type: Number, default: 0 },
        interestPortion: { type: Number, default: 0 },
        savingsPortion: { type: Number, default: 0 },
        restoredStatus: { type: String, default: '' }
      }
    ],
    fieldChanges: [
      {
        field: { type: String, default: '' },
        label: { type: String, default: '' },
        from: { type: String, default: '—' },
        to: { type: String, default: '—' }
      }
    ],
    changesSummary: { type: String, required: true },
    reason: { type: String, default: '' },
    deletionRequestId: { type: Schema.Types.ObjectId, ref: 'CollectionDeletionRequest', default: null }
  },
  { timestamps: true }
);

AuditLogSchema.index({ createdAt: -1 });
AuditLogSchema.index({ logCategory: 1, createdAt: -1 });
AuditLogSchema.index({ branchId: 1, logCategory: 1, createdAt: -1 });

export const AuditLog = createTenantModel(
  'AuditLog',
  mongoose.models.AuditLog || mongoose.model<IAuditLog>('AuditLog', AuditLogSchema)
);
