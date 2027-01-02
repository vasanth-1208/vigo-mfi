import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface ITakeToCover extends Document {
  branchId: mongoose.Types.ObjectId;
  date: Date;
  dateKey: string;
  groupId?: mongoose.Types.ObjectId | null;
  groupName: string;
  customerId?: mongoose.Types.ObjectId | null;
  customerName: string;
  staffId?: mongoose.Types.ObjectId | null;
  staffName?: string;
  amount: number;
  remarks: string;
  createdById?: mongoose.Types.ObjectId;
  createdByName?: string;
  updatedById?: mongoose.Types.ObjectId;
  updatedByName?: string;
  createdAt: Date;
  updatedAt: Date;
}

const TakeToCoverSchema: Schema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    date: { type: Date, required: true, index: true },
    dateKey: { type: String, required: true, index: true },
    groupId: { type: Schema.Types.ObjectId, ref: 'Group', required: false, default: null },
    groupName: { type: String, required: true, trim: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: false, default: null },
    customerName: { type: String, required: true, trim: true },
    staffId: { type: Schema.Types.ObjectId, ref: 'User', required: false, default: null },
    staffName: { type: String, default: '', trim: true },
    amount: {
      type: Number,
      required: true,
      validate: {
        validator: (v: number) => typeof v === 'number' && Number.isFinite(v) && v !== 0,
        message: 'Amount must be non-zero'
      }
    },
    remarks: { type: String, required: true, trim: true },
    createdById: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
    updatedById: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedByName: { type: String, default: '' }
  },
  { timestamps: true }
);

TakeToCoverSchema.index({ branchId: 1, dateKey: -1, createdAt: -1 });

export const TakeToCover = createTenantModel(
  'TakeToCover',
  mongoose.models.TakeToCover || mongoose.model<ITakeToCover>('TakeToCover', TakeToCoverSchema)
);
