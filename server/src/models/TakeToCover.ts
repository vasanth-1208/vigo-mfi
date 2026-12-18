import mongoose, { Schema, Document } from 'mongoose';

export interface ITakeToCover extends Document {
  branchId: mongoose.Types.ObjectId;
  date: Date;
  dateKey: string;
  groupId: mongoose.Types.ObjectId;
  groupName: string;
  customerId: mongoose.Types.ObjectId;
  customerName: string;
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
    groupId: { type: Schema.Types.ObjectId, ref: 'Group', required: true },
    groupName: { type: String, required: true, trim: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    customerName: { type: String, required: true, trim: true },
    amount: { type: Number, required: true, min: 1 },
    remarks: { type: String, required: true, trim: true },
    createdById: { type: Schema.Types.ObjectId, ref: 'User' },
    createdByName: { type: String, default: '' },
    updatedById: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedByName: { type: String, default: '' }
  },
  { timestamps: true }
);

TakeToCoverSchema.index({ branchId: 1, dateKey: -1, createdAt: -1 });

export const TakeToCover = mongoose.model<ITakeToCover>('TakeToCover', TakeToCoverSchema);
