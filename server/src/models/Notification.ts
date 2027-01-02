import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export type NotificationType =
  | 'TRANSFER_INITIATED'
  | 'TRANSFER_RECEIVED'
  | 'REVERSAL_REQUESTED'
  | 'REVERSAL_APPROVED'
  | 'REVERSAL_REJECTED'
  | 'FOLLOW_UP_ACTION'
  | 'SYSTEM';

export interface INotification extends Document {
  recipientUserId?: mongoose.Types.ObjectId | null;
  recipientRoles: string[];
  recipientBranchId?: mongoose.Types.ObjectId | null;
  type: NotificationType;
  title: string;
  message: string;
  link?: string;
  relatedEntityId?: string;
  actorId?: mongoose.Types.ObjectId | null;
  actorName?: string;
  actorBranchName?: string;
  readBy: mongoose.Types.ObjectId[];
  dismissedBy: mongoose.Types.ObjectId[];
  scheduledFor?: Date | null;
  pushDispatchedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const NotificationSchema = new Schema(
  {
    recipientUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    recipientRoles: [{ type: String }],
    recipientBranchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null, index: true },
    type: {
      type: String,
      enum: [
        'TRANSFER_INITIATED',
        'TRANSFER_RECEIVED',
        'REVERSAL_REQUESTED',
        'REVERSAL_APPROVED',
        'REVERSAL_REJECTED',
        'FOLLOW_UP_ACTION',
        'SYSTEM'
      ],
      default: 'SYSTEM',
      index: true
    },
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    link: { type: String, default: '/' },
    relatedEntityId: { type: String, default: '' },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actorName: { type: String, default: '' },
    actorBranchName: { type: String, default: '' },
    readBy: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    dismissedBy: [{ type: Schema.Types.ObjectId, ref: 'User' }],
    scheduledFor: { type: Date, default: null, index: true },
    pushDispatchedAt: { type: Date, default: null, index: true }
  },
  { timestamps: true }
);

NotificationSchema.index({ createdAt: -1 });

export const Notification = createTenantModel(
  'Notification',
  mongoose.models.Notification || mongoose.model<INotification>('Notification', NotificationSchema)
);
