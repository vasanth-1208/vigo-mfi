import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface IDeletedRecord extends Document {
  branchId?: mongoose.Types.ObjectId | null;
  branchName: string;
  branchCode: string;
  sourcePage: string;
  entityType: string;
  originalId: string;
  recordLabel: string;
  amount: number;
  deletedById?: mongoose.Types.ObjectId | null;
  deletedByName: string;
  deletedByRole: string;
  reason?: string;
  summaryLines: string[];
  snapshot: Record<string, any>;
  deletedAt: Date;
  expiresAt: Date;
}

const DeletedRecordSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null, index: true },
    branchName: { type: String, default: '' },
    branchCode: { type: String, default: '' },
    sourcePage: { type: String, required: true, index: true },
    entityType: { type: String, required: true, index: true },
    originalId: { type: String, default: '' },
    recordLabel: { type: String, required: true },
    amount: { type: Number, default: 0 },
    deletedById: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletedByName: { type: String, required: true },
    deletedByRole: { type: String, default: '' },
    reason: { type: String, default: '' },
    summaryLines: [{ type: String }],
    snapshot: { type: Schema.Types.Mixed, default: {} },
    deletedAt: { type: Date, default: Date.now, index: true },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    }
  },
  { timestamps: false }
);

// MongoDB TTL index: automatically purges archived deleted records after 7 days
DeletedRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
DeletedRecordSchema.index({ branchId: 1, deletedAt: -1 });

export const DeletedRecord = createTenantModel(
  'DeletedRecord',
  mongoose.models.DeletedRecord || mongoose.model<IDeletedRecord>('DeletedRecord', DeletedRecordSchema)
);
