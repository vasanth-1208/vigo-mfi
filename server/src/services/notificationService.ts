import mongoose from 'mongoose';
import { withPrimary } from '../config/tenantContext';
import { Notification, NotificationType } from '../models/Notification';

export interface CreateNotificationInput {
  recipientUserId?: any;
  recipientRoles?: string[];
  recipientBranchId?: any;
  type: NotificationType;
  title: string;
  message: string;
  link?: string;
  relatedEntityId?: string;
  actorId?: any;
  actorName?: string;
  actorBranchName?: string;
  scheduledFor?: Date | string | null;
}

export async function createNotification(input: CreateNotificationInput): Promise<void> {
  try {
    await withPrimary(() =>
      Notification.create({
        recipientUserId: input.recipientUserId ? new mongoose.Types.ObjectId(String(input.recipientUserId)) : null,
        recipientRoles: Array.isArray(input.recipientRoles) ? input.recipientRoles : [],
        recipientBranchId: input.recipientBranchId ? new mongoose.Types.ObjectId(String(input.recipientBranchId)) : null,
        type: input.type,
        title: input.title,
        message: input.message,
        link: input.link || '/',
        relatedEntityId: input.relatedEntityId ? String(input.relatedEntityId) : '',
        actorId: input.actorId ? new mongoose.Types.ObjectId(String(input.actorId)) : null,
        actorName: input.actorName || '',
        actorBranchName: input.actorBranchName || '',
        readBy: [],
        dismissedBy: [],
        scheduledFor: input.scheduledFor ? new Date(input.scheduledFor) : null
      })
    );
  } catch (err) {
    console.error('Non-fatal notification creation error:', err);
  }
}
