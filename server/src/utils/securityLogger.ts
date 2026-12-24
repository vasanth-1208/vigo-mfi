import { Request } from 'express';
import mongoose from 'mongoose';
import { AuthSecurityLog, SecurityEventType } from '../models/AuthSecurityLog';
import { withTenant } from '../config/tenantContext';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function extractClientIp(req?: Request | null): string {
  if (!req) return '';
  const cfIp = req.headers?.['cf-connecting-ip'];
  const xff = req.headers?.['x-forwarded-for'];
  const raw =
    (typeof cfIp === 'string' && cfIp.trim()) ||
    (typeof xff === 'string' && xff.split(',')[0]?.trim()) ||
    (Array.isArray(xff) && xff[0]?.trim()) ||
    req.ip ||
    req.socket?.remoteAddress ||
    '';
  return String(raw).replace(/^::ffff:/, '').trim().slice(0, 64);
}

export function extractDeviceSummary(req?: Request | null, explicitDeviceLabel?: unknown): string {
  const custom = typeof explicitDeviceLabel === 'string' ? explicitDeviceLabel.replace(/[\r\n\t]+/g, ' ').trim() : '';
  if (custom) {
    return custom.slice(0, 90);
  }
  if (!req) return '';
  const chModel = String(req.headers?.['sec-ch-ua-model'] || '').replace(/"/g, '').trim();
  const chPlatform = String(req.headers?.['sec-ch-ua-platform'] || '').replace(/"/g, '').trim();
  const ua = String(req.headers?.['user-agent'] || '');

  let os = chPlatform || '';
  if (!os) {
    if (/iPhone/i.test(ua)) os = 'iPhone';
    else if (/iPad/i.test(ua)) os = 'iPad';
    else if (/Android/i.test(ua)) {
      const m = ua.match(/Android\s+([\d.]+)/i);
      os = m ? `Android ${m[1]}` : 'Android';
    } else if (/Windows NT 10/i.test(ua)) os = 'Windows';
    else if (/Mac OS X/i.test(ua)) os = 'macOS';
    else if (/Linux/i.test(ua)) os = 'Linux';
  }

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  const parts = [chModel, os, browser].filter(Boolean);
  return parts.join(' • ').slice(0, 90) || ua.slice(0, 60);
}

export interface RecordSecurityEventInput {
  eventType: SecurityEventType;
  req?: Request | null;
  targetUserId?: string | mongoose.Types.ObjectId | null;
  targetUsername?: string;
  targetName?: string;
  targetRole?: string;
  branchId?: string | mongoose.Types.ObjectId | null;
  actorUserId?: string | mongoose.Types.ObjectId | null;
  actorUsername?: string;
  actorName?: string;
  clientType?: 'PWA' | 'BROWSER' | null;
  deviceModel?: string;
  ipAddress?: string;
  details?: string;
}

function toOptionalObjectId(val?: string | mongoose.Types.ObjectId | null): mongoose.Types.ObjectId | null {
  if (!val) return null;
  const s = String(val).trim();
  return mongoose.Types.ObjectId.isValid(s) ? new mongoose.Types.ObjectId(s) : null;
}

export async function recordSecurityEvent(input: RecordSecurityEventInput): Promise<void> {
  try {
    const reqUser = input.req?.user;
    const hdrClient = String(input.req?.headers?.['x-client-type'] || '').trim().toUpperCase();
    const resolvedClient =
      input.clientType ??
      (hdrClient === 'PWA' ? 'PWA' : hdrClient === 'BROWSER' ? 'BROWSER' : null);

    await withTenant('PP', () =>
      AuthSecurityLog.create({
        eventType: input.eventType,
        targetUserId: toOptionalObjectId(input.targetUserId),
        targetUsername: String(input.targetUsername || '').trim().slice(0, 60),
        targetName: String(input.targetName || '').trim().slice(0, 80),
        targetRole: String(input.targetRole || '').trim().slice(0, 30),
        branchId: toOptionalObjectId(input.branchId),
        actorUserId: toOptionalObjectId(input.actorUserId ?? reqUser?.id ?? reqUser?._id),
        actorUsername: String(input.actorUsername ?? reqUser?.username ?? '').trim().slice(0, 60),
        actorName: String(input.actorName ?? reqUser?.name ?? '').trim().slice(0, 80),
        clientType: resolvedClient,
        deviceModel: String(input.deviceModel ?? extractDeviceSummary(input.req)).trim().slice(0, 90),
        ipAddress: String(input.ipAddress ?? extractClientIp(input.req)).trim().slice(0, 64),
        details: String(input.details || '').trim().slice(0, 300),
        expiresAt: new Date(Date.now() + SEVEN_DAYS_MS)
      })
    );
  } catch (err) {
    console.warn('AuthSecurityLog write skipped:', (err as any)?.message || err);
  }
}
