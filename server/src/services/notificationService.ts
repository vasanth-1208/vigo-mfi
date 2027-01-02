import mongoose from 'mongoose';
import webpush from 'web-push';
import { withPrimary } from '../config/tenantContext';
import { Notification, NotificationType } from '../models/Notification';
import { PushSubscription } from '../models/PushSubscription';
import { User } from '../models/User';
import { extractBranchIdString } from '../utils/permissions';

let vapidConfiguredForKey = '';
let dispatcherStarted = false;

export function getVapidPublicKey(): string {
  return String(process.env.VAPID_PUBLIC_KEY || '').trim();
}

export function isWebPushConfigured(): boolean {
  return Boolean(
    String(process.env.VAPID_PUBLIC_KEY || '').trim() &&
      String(process.env.VAPID_PRIVATE_KEY || '').trim()
  );
}

function ensureVapidConfigured(): boolean {
  const pub = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const priv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(process.env.VAPID_SUBJECT || 'mailto:support@vigomfi.com').trim();
  if (!pub || !priv) return false;
  if (vapidConfiguredForKey !== `${pub}:${priv}`) {
    try {
      webpush.setVapidDetails(subject, pub, priv);
      vapidConfiguredForKey = `${pub}:${priv}`;
    } catch (err) {
      console.error('Failed to configure Web Push VAPID keys:', err);
      return false;
    }
  }
  return true;
}

export async function sendWebPushForNotification(notifDoc: any): Promise<number> {
  if (!notifDoc || process.env.NODE_ENV === 'test') return 0;
  if (!ensureVapidConfigured()) return 0;

  try {
    const actorIdStr = notifDoc.actorId ? String(notifDoc.actorId) : '';
    const userFilter: any = { active: { $ne: false } };

    if (notifDoc.recipientUserId) {
      userFilter._id = new mongoose.Types.ObjectId(String(notifDoc.recipientUserId));
    } else if (Array.isArray(notifDoc.recipientRoles) && notifDoc.recipientRoles.length > 0) {
      userFilter.role = { $in: notifDoc.recipientRoles };
    } else {
      return 0;
    }

    const candidates = await withPrimary(() =>
      User.find(userFilter).select('_id role branchId tokenVersion').lean()
    );

    const targetBranchStr = extractBranchIdString(notifDoc.recipientBranchId);
    const eligibleUsers = (candidates as any[]).filter((u) => {
      if (actorIdStr && String(u._id) === actorIdStr) return false;
      if (notifDoc.recipientUserId) return true;
      if (u.role === 'MAIN_ADMIN' || !targetBranchStr) return true;
      const uBranchStr = extractBranchIdString(u.branchId);
      return !uBranchStr || uBranchStr === targetBranchStr;
    });

    if (eligibleUsers.length === 0) return 0;

    const tokenVersionByUid = new Map<string, number>();
    const eligibleIds: mongoose.Types.ObjectId[] = [];
    for (const u of eligibleUsers) {
      const uid = String(u._id);
      tokenVersionByUid.set(uid, typeof u.tokenVersion === 'number' ? u.tokenVersion : 0);
      eligibleIds.push(new mongoose.Types.ObjectId(uid));
    }

    const subs = await withPrimary(() =>
      PushSubscription.find({ userId: { $in: eligibleIds } }).lean()
    );
    if (!subs || subs.length === 0) return 0;

    const validSubs = (subs as any[]).filter((sub) => {
      const expectedTv = tokenVersionByUid.get(String(sub.userId));
      return expectedTv !== undefined && Number(sub.tokenVersion || 0) === expectedTv;
    });
    if (validSubs.length === 0) return 0;

    const payload = JSON.stringify({
      notificationId: String(notifDoc._id || ''),
      title: String(notifDoc.title || 'Vigo MFI Alert'),
      body: String(notifDoc.message || ''),
      url: String(notifDoc.link || '/notifications'),
      type: String(notifDoc.type || 'SYSTEM'),
      tag: `${String(notifDoc.type || 'SYSTEM')}-${String(notifDoc.relatedEntityId || notifDoc._id || Date.now())}`
    });

    let sentCount = 0;
    const staleEndpoints: string[] = [];

    await Promise.all(
      validSubs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.keys?.p256dh,
                auth: sub.keys?.auth
              }
            },
            payload,
            { TTL: 24 * 60 * 60 }
          );
          sentCount++;
        } catch (err: any) {
          const code = Number(err?.statusCode || err?.status || 0);
          if (code === 404 || code === 410) {
            staleEndpoints.push(sub.endpoint);
          } else {
            console.warn('Web Push send error:', err?.message || err);
          }
        }
      })
    );

    if (staleEndpoints.length > 0) {
      await withPrimary(() =>
        PushSubscription.deleteMany({ endpoint: { $in: staleEndpoints } })
      ).catch(() => {});
    }

    await withPrimary(() =>
      Notification.updateOne({ _id: notifDoc._id }, { $set: { pushDispatchedAt: new Date() } })
    ).catch(() => {});

    return sentCount;
  } catch (err) {
    console.error('Non-fatal Web Push fan-out error:', err);
    return 0;
  }
}

export async function dispatchDueScheduledNotifications(): Promise<void> {
  if (process.env.NODE_ENV === 'test' || !ensureVapidConfigured()) return;
  try {
    const now = new Date();
    for (let i = 0; i < 20; i++) {
      const claimed = await withPrimary(() =>
        Notification.findOneAndUpdate(
          {
            scheduledFor: { $ne: null, $lte: now },
            pushDispatchedAt: null
          },
          { $set: { pushDispatchedAt: now } },
          { new: true }
        ).lean()
      );
      if (!claimed) break;
      await sendWebPushForNotification(claimed);
    }
  } catch (err) {
    console.error('Non-fatal scheduled notification dispatcher error:', err);
  }
}

export function startScheduledNotificationDispatcher(): void {
  if (dispatcherStarted || process.env.NODE_ENV === 'test') return;
  dispatcherStarted = true;
  setInterval(() => {
    void dispatchDueScheduledNotifications();
  }, 60 * 1000);
}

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
    const schedDate = input.scheduledFor ? new Date(input.scheduledFor) : null;
    const shouldPushNow = !schedDate || schedDate.getTime() <= Date.now();
    const created = await withPrimary(() =>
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
        scheduledFor: schedDate,
        pushDispatchedAt: null
      })
    );
    if (shouldPushNow && created) {
      void sendWebPushForNotification(created);
    }
  } catch (err) {
    console.error('Non-fatal notification creation error:', err);
  }
}
