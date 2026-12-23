import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface IDashboardSnapshot extends Document {
  branchId: mongoose.Types.ObjectId;
  dateKey: string; // YYYY-MM-DD (IST)
  isHistorical: boolean;
  dirtySlices?: string[];
  metrics: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

const DashboardSnapshotSchema: Schema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    dateKey: { type: String, required: true, trim: true },
    isHistorical: { type: Boolean, default: false },
    dirtySlices: { type: [String], default: [] },
    metrics: { type: Schema.Types.Mixed, required: true }
  },
  { timestamps: true }
);

DashboardSnapshotSchema.index({ branchId: 1, dateKey: 1 }, { unique: true });
DashboardSnapshotSchema.index({ branchId: 1, isHistorical: 1, dateKey: -1 });

export const DashboardSnapshot = createTenantModel(
  'DashboardSnapshot',
  mongoose.model<IDashboardSnapshot>('DashboardSnapshot', DashboardSnapshotSchema)
);
