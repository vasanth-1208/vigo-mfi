import mongoose, { Schema, Document } from 'mongoose';
import { registerTenantSchema } from '../config/tenantContext';

export type SecurityEventType =
  | 'LOGIN_SUCCESS'
  | 'LOGIN_FAILED'
  | 'LOGOUT'
  | 'AUTO_LOGOUT'
  | 'FORCE_LOGOUT_USER'
  | 'FORCE_LOGOUT_ALL'
  | 'PASSWORD_CHANGE_REQUESTED'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_CHANGE_REJECTED'
  | 'PASSWORD_RESET'
  | 'PERMISSION_CHANGED'
  | 'USER_CREATED'
  | 'USER_UPDATED'
  | 'USER_DELETED'
  | 'DB_BACKUP_EXPORTED';

export interface IAuthSecurityLog extends Document {
  eventType: SecurityEventType;
  targetUserId?: mongoose.Types.ObjectId | null;
  targetUsername?: string;
  targetName?: string;
  targetRole?: string;
  branchId?: mongoose.Types.ObjectId | null;
  actorUserId?: mongoose.Types.ObjectId | null;
  actorUsername?: string;
  actorName?: string;
  clientType?: 'PWA' | 'BROWSER' | null;
  deviceModel?: string;
  ipAddress?: string;
  details?: string;
  expiresAt: Date;
  createdAt: Date;
}

const AuthSecurityLogSchema: Schema = new Schema(
  {
    eventType: {
      type: String,
      enum: [
        'LOGIN_SUCCESS',
        'LOGIN_FAILED',
        'LOGOUT',
        'AUTO_LOGOUT',
        'FORCE_LOGOUT_USER',
        'FORCE_LOGOUT_ALL',
        'PASSWORD_CHANGE_REQUESTED',
        'PASSWORD_CHANGED',
        'PASSWORD_CHANGE_REJECTED',
        'PASSWORD_RESET',
        'PERMISSION_CHANGED',
        'USER_CREATED',
        'USER_UPDATED',
        'USER_DELETED',
        'DB_BACKUP_EXPORTED'
      ],
      required: true
    },
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    targetUsername: { type: String, default: '' },
    targetName: { type: String, default: '' },
    targetRole: { type: String, default: '' },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actorUsername: { type: String, default: '' },
    actorName: { type: String, default: '' },
    clientType: { type: String, enum: ['PWA', 'BROWSER', null], default: null },
    deviceModel: { type: String, default: '' },
    ipAddress: { type: String, default: '' },
    details: { type: String, default: '' },
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
    }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

// Automatically delete security logs after 7 days
AuthSecurityLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
AuthSecurityLogSchema.index({ targetUserId: 1, createdAt: -1 });
AuthSecurityLogSchema.index({ createdAt: -1 });

export const AuthSecurityLog = mongoose.model<IAuthSecurityLog>('AuthSecurityLog', AuthSecurityLogSchema);
registerTenantSchema('AuthSecurityLog', AuthSecurityLogSchema);
