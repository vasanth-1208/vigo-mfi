import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface ILedgerEntrySnapshot {
  particulars: string;
  category?: string;
  entityType?: string;
  amount: number;
  details?: string;
  vNo?: string;
}

export interface IDailyLedgerSnapshot extends Document {
  branchId: mongoose.Types.ObjectId;
  dateKey: string; // YYYY-MM-DD (IST)
  openingBalance: number;
  totalCredits: number;
  totalDebits: number;
  closingBalance: number;
  isHistorical?: boolean;
  credits?: ILedgerEntrySnapshot[];
  debits?: ILedgerEntrySnapshot[];
  createdAt: Date;
  updatedAt: Date;
}

const LedgerEntrySnapshotSchema = new Schema(
  {
    particulars: { type: String, default: '' },
    category: { type: String, default: '' },
    entityType: { type: String, default: '' },
    amount: { type: Number, required: true },
    details: { type: String, default: '' },
    vNo: { type: String, default: '' }
  },
  { _id: false }
);

const DailyLedgerSnapshotSchema: Schema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    dateKey: { type: String, required: true, trim: true },
    openingBalance: { type: Number, required: true },
    totalCredits: { type: Number, required: true },
    totalDebits: { type: Number, required: true },
    closingBalance: { type: Number, required: true },
    isHistorical: { type: Boolean, default: false },
    credits: { type: [LedgerEntrySnapshotSchema], default: undefined },
    debits: { type: [LedgerEntrySnapshotSchema], default: undefined }
  },
  { timestamps: true }
);

DailyLedgerSnapshotSchema.index({ branchId: 1, dateKey: 1 }, { unique: true });
DailyLedgerSnapshotSchema.index({ branchId: 1, isHistorical: 1, dateKey: -1 });

export const DailyLedgerSnapshot = createTenantModel(
  'DailyLedgerSnapshot',
  mongoose.model<IDailyLedgerSnapshot>('DailyLedgerSnapshot', DailyLedgerSnapshotSchema)
);
