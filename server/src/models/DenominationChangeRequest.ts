import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface IDenominationChangeRequest extends Document {
  branchId: mongoose.Types.ObjectId;
  date: Date;
  dateKey: string;
  requestPayload: Record<string, any>;
  requestedById: mongoose.Types.ObjectId;
  requestedByName: string;
  requestedByRole: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  totalPhysicalCash: number;
  totalCounted: number;
  systemBalance: number;
  variance: number;
  notes: string;
  reviewedById: mongoose.Types.ObjectId | null;
  reviewedByName: string;
  reviewedAt: Date | null;
  reviewNotes: string;
  createdAt: Date;
  updatedAt: Date;
}

const DenominationChangeRequestSchema: Schema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    date: { type: Date, required: true },
    dateKey: { type: String, required: true, trim: true },
    requestPayload: { type: Schema.Types.Mixed, required: true },
    requestedById: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    requestedByName: { type: String, required: true, trim: true },
    requestedByRole: { type: String, default: 'BRANCH_ADMIN', trim: true },
    status: { type: String, enum: ['PENDING', 'APPROVED', 'REJECTED'], default: 'PENDING' },
    totalPhysicalCash: { type: Number, default: 0 },
    totalCounted: { type: Number, default: 0 },
    systemBalance: { type: Number, default: 0 },
    variance: { type: Number, default: 0 },
    notes: { type: String, default: '' },
    reviewedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedByName: { type: String, default: '' },
    reviewedAt: { type: Date, default: null },
    reviewNotes: { type: String, default: '' }
  },
  { timestamps: true }
);

DenominationChangeRequestSchema.index({ branchId: 1, dateKey: -1, status: 1 });
DenominationChangeRequestSchema.index({ branchId: 1, status: 1, createdAt: -1 });

export const DenominationChangeRequest = createTenantModel(
  'DenominationChangeRequest',
  mongoose.model<IDenominationChangeRequest>('DenominationChangeRequest', DenominationChangeRequestSchema)
);
