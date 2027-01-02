import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface IPushSubscription extends Document {
  userId: mongoose.Types.ObjectId;
  role: string;
  branchId?: mongoose.Types.ObjectId | null;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  tokenVersion: number;
  clientType: 'PWA' | 'BROWSER';
  userAgent: string;
  lastUsedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const PushSubscriptionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    role: { type: String, required: true, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null, index: true },
    endpoint: { type: String, required: true, unique: true, trim: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true }
    },
    tokenVersion: { type: Number, default: 0, index: true },
    clientType: { type: String, enum: ['PWA', 'BROWSER'], default: 'PWA' },
    userAgent: { type: String, default: '' },
    lastUsedAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

PushSubscriptionSchema.index({ userId: 1, tokenVersion: 1 });

export const PushSubscription = createTenantModel(
  'PushSubscription',
  mongoose.models.PushSubscription ||
    mongoose.model<IPushSubscription>('PushSubscription', PushSubscriptionSchema)
);
