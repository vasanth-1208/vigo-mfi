import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export type CashBankDirection = 'CASH_TO_BANK' | 'BANK_TO_CASH';

export interface ICashBankNote extends Document {
  branchId: mongoose.Types.ObjectId;
  date: Date;
  dateKey: string;
  direction: CashBankDirection;
  amount: number;
  currentAccountId?: string;
  bankAccountLabel?: string;
  staffId?: mongoose.Types.ObjectId | null;
  staffName?: string;
  liveCashBalanceAtEntry: number;
  liveBankBalanceAtEntry: number;
  remarks: string;
  createdById?: mongoose.Types.ObjectId;
  createdByName?: string;
  updatedById?: mongoose.Types.ObjectId;
  updatedByName?: string;
  createdAt: Date;
  updatedAt: Date;
}

const CashBankNoteSchema: Schema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    date: { type: Date, required: true, index: true },
    dateKey: { type: String, required: true, index: true },
    direction: {
      type: String,
      enum: ['CASH_TO_BANK', 'BANK_TO_CASH'],
      required: true,
      index: true
    },
    amount: {
      type: Number,
      required: true,
      validate: {
        validator: (v: number) => typeof v === 'number' && Number.isFinite(v) && v > 0,
        message: 'Amount must be greater than zero'
      }
    },
    currentAccountId: { type: String, default: '' },
    bankAccountLabel: { type: String, default: '' },
    staffId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    staffName: { type: String, default: '', trim: true },
    liveCashBalanceAtEntry: { type: Number, required: true, default: 0 },
    liveBankBalanceAtEntry: { type: Number, required: true, default: 0 },
    remarks: { type: String, required: true, trim: true },
    createdById: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
    updatedById: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedByName: { type: String, default: '' }
  },
  { timestamps: true }
);

CashBankNoteSchema.index({ branchId: 1, dateKey: -1, createdAt: -1 });

export const CashBankNote = createTenantModel(
  'CashBankNote',
  mongoose.models.CashBankNote || mongoose.model<ICashBankNote>('CashBankNote', CashBankNoteSchema)
);
