import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface IExpense extends Document {
  voucherNumber: string;
  voucherType?: 'DR' | 'CR';
  branchId: mongoose.Types.ObjectId;
  expenseDate: Date;
  category: string;
  amount: number;
  billRef: string;
  description: string;
  travelKM: number;
  fuelRate: number; // per km rate
  staffId: mongoose.Types.ObjectId | null;
  staffName: string;
  paymentMethod: 'CASH' | 'BANK';
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  approvedById: mongoose.Types.ObjectId | null;
  isBackdatedRequest?: boolean;
  requestedById?: mongoose.Types.ObjectId | null;
  requestedByName?: string;
  rejectedById?: mongoose.Types.ObjectId | null;
  rejectedAt?: Date | null;
  rejectionReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const ExpenseSchema: Schema = new Schema(
  {
    voucherNumber: { type: String, default: '', trim: true },
    voucherType: { type: String, enum: ['DR', 'CR'], default: 'DR' },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    expenseDate: { type: Date, default: Date.now },
    category: { type: String, required: true, trim: true },
    amount: { type: Number, required: true },
    billRef: { type: String, default: '' },
    description: { type: String, default: '' },
    travelKM: { type: Number, default: 0 },
    fuelRate: { type: Number, default: 0 },
    staffId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    staffName: { type: String, default: '' },
    paymentMethod: { type: String, enum: ['CASH', 'BANK'], default: 'CASH' },
    status: { type: String, enum: ['PENDING', 'APPROVED', 'REJECTED'], default: 'APPROVED' },
    approvedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    isBackdatedRequest: { type: Boolean, default: false },
    requestedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    requestedByName: { type: String, default: '' },
    rejectedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: '' }
  },
  { timestamps: true }
);

ExpenseSchema.index({ branchId: 1, expenseDate: 1 });
ExpenseSchema.index({ branchId: 1, status: 1, expenseDate: 1 });
ExpenseSchema.index({ category: 1 });
ExpenseSchema.index({ voucherNumber: 1 });

export const Expense = createTenantModel('Expense', mongoose.model<IExpense>('Expense', ExpenseSchema));
