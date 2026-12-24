import mongoose, { Schema, Document } from 'mongoose';
import { registerTenantSchema } from '../config/tenantContext';

export type UserRole = 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'BRANCH_MANAGER' | 'COLLECTION_STAFF';

export type PermissionLevel = 'NONE' | 'VIEW' | 'EDIT' | 'DELETE';

export type CollectionsViewMode = 'MODERN' | 'CLASSIC';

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
  tokenVersion?: number;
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
    tokenVersion: { type: Number, default: 1 }
  },
  { timestamps: true }
);

UserSchema.index({ branchId: 1, role: 1 });

export const User = mongoose.model<IUser>('User', UserSchema);
registerTenantSchema('User', UserSchema);
