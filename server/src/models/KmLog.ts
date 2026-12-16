import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export type KmLogStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAID';

export interface IKmLog extends Document {
  branchId: mongoose.Types.ObjectId;
  staffId: mongoose.Types.ObjectId;
  staffName: string;
  date: Date;
  dateKey: string;
  tripNumber: number;
  routeNote: string;
  startKm: number;
  endKm: number;
  totalKm: number;
  status: KmLogStatus;
  ratePerKm: number;
  payoutAmount: number;
  expenseId?: mongoose.Types.ObjectId | null;
  voucherNumber?: string;
  paymentMethod?: 'CASH' | 'BANK';
  approvedById?: mongoose.Types.ObjectId | null;
  approvedByName?: string;
  approvedAt?: Date;
  rejectionReason?: string;
  paidById?: mongoose.Types.ObjectId | null;
  paidByName?: string;
  paidAt?: Date;
  deletionRequested?: boolean;
  deletionReason?: string;
  deletionRequestedById?: mongoose.Types.ObjectId | null;
  deletionRequestedByName?: string;
  deletionRequestedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const KmLogSchema = new Schema<IKmLog>(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    staffId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    staffName: { type: String, required: true, trim: true },
    date: { type: Date, required: true, index: true },
    dateKey: { type: String, required: true, trim: true, index: true },
    tripNumber: { type: Number, default: 1, min: 1 },
    routeNote: { type: String, default: '', trim: true },
    startKm: { type: Number, default: 0, min: 0 },
    endKm: { type: Number, default: 0, min: 0 },
    totalKm: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED', 'PAID'],
      default: 'PENDING',
      index: true
    },
    ratePerKm: { type: Number, default: 0, min: 0 },
    payoutAmount: { type: Number, default: 0, min: 0 },
    expenseId: { type: Schema.Types.ObjectId, ref: 'Expense', default: null },
    voucherNumber: { type: String, default: '' },
    paymentMethod: { type: String, enum: ['CASH', 'BANK'], default: 'CASH' },
    approvedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedByName: { type: String, default: '' },
    approvedAt: { type: Date },
    rejectionReason: { type: String, default: '' },
    paidById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    paidByName: { type: String, default: '' },
    paidAt: { type: Date },
    deletionRequested: { type: Boolean, default: false, index: true },
    deletionReason: { type: String, default: '', trim: true },
    deletionRequestedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletionRequestedByName: { type: String, default: '' },
    deletionRequestedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

KmLogSchema.index({ branchId: 1, dateKey: -1, staffId: 1, tripNumber: 1 });
KmLogSchema.index({ branchId: 1, status: 1, dateKey: -1 });

export const KmLog = createTenantModel('KmLog', mongoose.model<IKmLog>('KmLog', KmLogSchema));
