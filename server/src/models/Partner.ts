import mongoose, { Schema, Document } from 'mongoose';
import { registerTenantSchema } from '../config/tenantContext';

export type PartnerStatus = 'ACTIVE' | 'RELIEVED';

export interface IPartner extends Document {
  code: string;
  name: string;
  phone: string;
  email: string;
  roleTitle: string;
  sharePercent: number;
  status: PartnerStatus;
  joinedDate?: Date | null;
  relievedDate?: Date | null;
  notes: string;
  active: boolean;
  createdBy?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const PartnerSchema: Schema = new Schema(
  {
    code: { type: String, required: true, trim: true, uppercase: true, index: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, default: '', trim: true },
    email: { type: String, default: '', trim: true },
    roleTitle: { type: String, default: 'Managing Partner', trim: true },
    sharePercent: { type: Number, default: 0, min: 0, max: 100 },
    status: { type: String, enum: ['ACTIVE', 'RELIEVED'], default: 'ACTIVE', index: true },
    joinedDate: { type: Date, default: null },
    relievedDate: { type: Date, default: null },
    notes: { type: String, default: '', trim: true },
    active: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

PartnerSchema.index({ name: 1 }, { unique: true });

export const Partner = mongoose.model<IPartner>('Partner', PartnerSchema);
registerTenantSchema('Partner', PartnerSchema);
