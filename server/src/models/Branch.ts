import mongoose, { Schema, Document } from 'mongoose';
import { registerTenantSchema } from '../config/tenantContext';

export interface IBranchCurrentAccount {
  _id?: mongoose.Types.ObjectId;
  label: string;
  accountNumber: string;
  balance: number;
}

export interface IBranch extends Document {
  code: string;
  name: string;
  address: string;
  phone: string;
  currentAccountNumber: string;
  currentAccounts: IBranchCurrentAccount[];
  cashBalance: number;
  bankBalance: number;
  caUpdatedAt?: Date | null;
  manualCaUpdatedAt?: Date | null;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const BranchCurrentAccountSchema = new Schema<IBranchCurrentAccount>(
  {
    label: { type: String, default: '', trim: true },
    accountNumber: { type: String, required: true, trim: true },
    balance: { type: Number, default: 0 }
  },
  { _id: true }
);

const BranchSchema: Schema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    address: { type: String, default: '' },
    phone: { type: String, default: '' },
    currentAccountNumber: { type: String, default: '', trim: true },
    currentAccounts: { type: [BranchCurrentAccountSchema], default: [] },
    cashBalance: { type: Number, default: 0 },
    bankBalance: { type: Number, default: 0 },
    caUpdatedAt: { type: Date, default: null },
    manualCaUpdatedAt: { type: Date, default: null },
    active: { type: Boolean, default: true }
  },
  { timestamps: true }
);

export const Branch = mongoose.model<IBranch>('Branch', BranchSchema);
registerTenantSchema('Branch', BranchSchema);
