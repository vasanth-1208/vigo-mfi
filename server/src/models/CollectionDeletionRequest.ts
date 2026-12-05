import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface ICollectionDeletionAllocationSnapshot {
  installmentId: mongoose.Types.ObjectId;
  installmentNumber?: number | null;
  dueDate?: Date | null;
  amount: number;
  principalPortion: number;
  interestPortion: number;
  savingsPortion: number;
}

export interface ICollectionDeletionRequest extends Document {
  branchId: mongoose.Types.ObjectId;
  paymentId: mongoose.Types.ObjectId;
  receiptNumber: string;
  loanId: mongoose.Types.ObjectId;
  loanNumber: string;
  customerId: mongoose.Types.ObjectId;
  customerName: string;
  customerCode?: string;
  customerPhone?: string;
  groupId?: mongoose.Types.ObjectId | null;
  groupName?: string;
  groupCode?: number | null;
  installmentNumber?: number | null;
  installmentDueDate?: Date | null;
  amount: number;
  paymentDate: Date;
  paymentMethod: string;
  allocationsSnapshot: ICollectionDeletionAllocationSnapshot[];
  collectorId?: mongoose.Types.ObjectId | null;
  collectorName: string;
  requestedById: mongoose.Types.ObjectId;
  requestedByName: string;
  requestedByRole: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reviewedById?: mongoose.Types.ObjectId | null;
  reviewedByName?: string;
  reviewedByRole?: string;
  reviewedAt?: Date | null;
  reviewNotes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const CollectionDeletionRequestSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    paymentId: { type: Schema.Types.ObjectId, ref: 'Payment', required: true, index: true },
    receiptNumber: { type: String, required: true, trim: true },
    loanId: { type: Schema.Types.ObjectId, ref: 'Loan', required: true, index: true },
    loanNumber: { type: String, required: true, trim: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    customerName: { type: String, required: true, trim: true },
    customerCode: { type: String, default: '' },
    customerPhone: { type: String, default: '' },
    groupId: { type: Schema.Types.ObjectId, ref: 'Group', default: null },
    groupName: { type: String, default: '' },
    groupCode: { type: Number, default: null },
    installmentNumber: { type: Number, default: null },
    installmentDueDate: { type: Date, default: null },
    amount: { type: Number, required: true },
    paymentDate: { type: Date, required: true },
    paymentMethod: { type: String, default: 'CASH' },
    allocationsSnapshot: [
      {
        installmentId: { type: Schema.Types.ObjectId, ref: 'Installment', required: true },
        installmentNumber: { type: Number, default: null },
        dueDate: { type: Date, default: null },
        amount: { type: Number, required: true },
        principalPortion: { type: Number, default: 0 },
        interestPortion: { type: Number, default: 0 },
        savingsPortion: { type: Number, default: 0 }
      }
    ],
    collectorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    collectorName: { type: String, default: '' },
    requestedById: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    requestedByName: { type: String, required: true },
    requestedByRole: { type: String, required: true },
    reason: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED'],
      default: 'PENDING',
      index: true
    },
    reviewedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedByName: { type: String, default: '' },
    reviewedByRole: { type: String, default: '' },
    reviewedAt: { type: Date, default: null },
    reviewNotes: { type: String, default: '' }
  },
  { timestamps: true }
);

export const CollectionDeletionRequest = createTenantModel(
  'CollectionDeletionRequest',
  mongoose.models.CollectionDeletionRequest ||
    mongoose.model<ICollectionDeletionRequest>('CollectionDeletionRequest', CollectionDeletionRequestSchema)
);
