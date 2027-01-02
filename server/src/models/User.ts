import mongoose, { Schema, Document } from 'mongoose';
import { registerTenantSchema } from '../config/tenantContext';

export type UserRole = 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'BRANCH_MANAGER' | 'COLLECTION_STAFF';

export type PermissionLevel = 'NONE' | 'VIEW' | 'EDIT' | 'DELETE';

export type CollectionsViewMode = 'MODERN' | 'CLASSIC';

export type MessageLanguage = 'EN' | 'TA';

export type BranchPermissionsMap = Record<string, Record<string, PermissionLevel>>;

export interface IUser extends Document {
  username: string;
  passwordHash: string;
  name: string;
  role: UserRole;
  branchId: mongoose.Types.ObjectId | null;
  phone: string;
  active: boolean;
  allowedPages?: string[];
  branchPermissions?: BranchPermissionsMap;
  collectionsViewMode?: CollectionsViewMode;
  messageLanguage?: MessageLanguage;
  tokenVersion?: number;
  lastSeenAt?: Date | null;
  lastLoginAt?: Date | null;
  lastClientType?: 'PWA' | 'BROWSER' | null;
  lastDevice?: string | null;
  lastLoginIp?: string | null;
  autoLogoutMinutes?: number;
  forcePasswordChange?: boolean;
  pendingPasswordChange?: {
    passwordHash?: string;
    requestedAt?: Date | null;
    deviceModel?: string;
    ipAddress?: string;
  } | null;
  isExplicitlyOffline?: boolean;
  lastLocation?: {
    lat?: number | null;
    lng?: number | null;
    accuracy?: number | null;
    updatedAt?: Date | null;
  } | null;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema: Schema = new Schema(
  {
    username: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    role: { 
      type: String, 
      enum: ['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER', 'COLLECTION_STAFF'], 
      required: true,
      default: 'COLLECTION_STAFF'
    },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
    phone: { type: String, default: '' },
    active: { type: Boolean, default: true },
    allowedPages: { type: [String], default: [] },
    branchPermissions: { type: Schema.Types.Mixed, default: {} },
    collectionsViewMode: {
      type: String,
      enum: ['MODERN', 'CLASSIC'],
      default: 'MODERN'
    },
    messageLanguage: {
      type: String,
      enum: ['EN', 'TA'],
      default: 'EN'
    },
    tokenVersion: { type: Number, default: 1 },
    lastSeenAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    lastClientType: { type: String, enum: ['PWA', 'BROWSER'], default: null },
    lastDevice: { type: String, default: null },
    lastLoginIp: { type: String, default: null },
    autoLogoutMinutes: { type: Number, default: 0 },
    forcePasswordChange: { type: Boolean, default: false },
    pendingPasswordChange: {
      type: {
        passwordHash: { type: String, required: true },
        requestedAt: { type: Date, required: true },
        deviceModel: { type: String, default: '' },
        ipAddress: { type: String, default: '' }
      },
      default: null
    },
    isExplicitlyOffline: { type: Boolean, default: false },
    lastLocation: {
      lat: { type: Number, default: null },
      lng: { type: Number, default: null },
      accuracy: { type: Number, default: null },
      updatedAt: { type: Date, default: null }
    }
  },
  { timestamps: true }
);

UserSchema.index({ branchId: 1, role: 1 });

export const User = mongoose.model<IUser>('User', UserSchema);
registerTenantSchema('User', UserSchema);
