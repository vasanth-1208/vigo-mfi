import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface IBranchTransfer extends Document {
  transferNumber: string;
  counterpartTransferNumber?: string;
  pairedTransferId?: mongoose.Types.ObjectId | null;
  direction?: 'OUTGOING' | 'INCOMING';
  sourceBranchId: mongoose.Types.ObjectId;
  destinationBranchId: mongoose.Types.ObjectId;
  transferDate: Date;
  sentDate?: Date | null;
  receivedDate?: Date | null;
  amount: number;
  accountType: 'CASH' | 'BANK';
  purpose: string;
  status: 'PENDING' | 'COMPLETED' | 'CANCELLED';
  createdById: mongoose.Types.ObjectId | null;
  receivedById: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const BranchTransferSchema: Schema = new Schema(
  {
    transferNumber: { type: String, required: true, unique: true },
    counterpartTransferNumber: { type: String, default: '' },
    pairedTransferId: { type: Schema.Types.ObjectId, default: null },
    direction: { type: String, enum: ['OUTGOING', 'INCOMING'], default: undefined },
    sourceBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    destinationBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    transferDate: { type: Date, default: Date.now },
    sentDate: { type: Date, default: null },
    receivedDate: { type: Date, default: null },
    amount: { type: Number, required: true },
    accountType: { type: String, enum: ['CASH', 'BANK'], default: 'CASH' },
    purpose: { type: String, default: '' },
    status: { type: String, enum: ['PENDING', 'COMPLETED', 'CANCELLED'], default: 'COMPLETED' },
    createdById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    receivedById: { type: Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

BranchTransferSchema.index({ sourceBranchId: 1, transferDate: 1 });
BranchTransferSchema.index({ destinationBranchId: 1, transferDate: 1 });
BranchTransferSchema.index({ status: 1, direction: 1 });

export const BranchTransfer = createTenantModel('BranchTransfer', mongoose.model<IBranchTransfer>('BranchTransfer', BranchTransferSchema));
