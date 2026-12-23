import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export interface ICustomer extends Document {
  customerId: string;
  name: string;
  phone: string;
  guardianRelation?: 'W/O' | 'D/O' | 'S/O' | 'C/O' | '';
  spouseName?: string;
  nomineeName?: string;
  nomineeRelationship?: string;
  nomineePhone: string;
  address: string;
  area: string;
  location?: {
    lat: number;
    lng: number;
    updatedAt?: Date | null;
  } | null;
  branchId: mongoose.Types.ObjectId;
  activeGroupId: mongoose.Types.ObjectId | null;
  smartCardNumber?: string;
  aadharNumber?: string;
  voterIdNumber?: string;
  panNumber?: string;
  status: 'ACTIVE' | 'INACTIVE' | 'BLOCKED';
  noReloan?: boolean;
  noReloanReason?: string;
  noReloanBy?: mongoose.Types.ObjectId | null;
  noReloanByName?: string;
  noReloanAt?: Date | null;
  notes: string;
  createdAt: Date;
  updatedAt: Date;
}

const CustomerSchema: Schema = new Schema(
  {
    customerId: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, default: '', trim: true },
    guardianRelation: { type: String, enum: ['', 'W/O', 'D/O', 'S/O', 'C/O'], default: '' },
    spouseName: { type: String, default: '', trim: true },
    nomineeName: { type: String, default: '', trim: true },
    nomineeRelationship: { type: String, default: '', trim: true },
    nomineePhone: { type: String, default: '', trim: true },
    address: { type: String, default: '', trim: true },
    area: { type: String, default: '', trim: true },
    location: {
      lat: { type: Number },
      lng: { type: Number },
      updatedAt: { type: Date }
    },
    smartCardNumber: { type: String, default: '', trim: true },
    aadharNumber: { type: String, default: '', trim: true },
    voterIdNumber: { type: String, default: '', trim: true },
    panNumber: { type: String, default: '', trim: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    activeGroupId: { type: Schema.Types.ObjectId, ref: 'Group', default: null },
    status: { type: String, enum: ['ACTIVE', 'INACTIVE', 'BLOCKED'], default: 'ACTIVE' },
    noReloan: { type: Boolean, default: false },
    noReloanReason: { type: String, default: '', trim: true },
    noReloanBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    noReloanByName: { type: String, default: '', trim: true },
    noReloanAt: { type: Date, default: null },
    notes: { type: String, default: '' }
  },
  { timestamps: true }
);

CustomerSchema.index({ branchId: 1, name: 1 });
CustomerSchema.index({ branchId: 1, status: 1 });
CustomerSchema.index({ branchId: 1, activeGroupId: 1 });
CustomerSchema.index({ phone: 1 });
CustomerSchema.index({ area: 1 });
CustomerSchema.index({ aadharNumber: 1 });
CustomerSchema.index({ voterIdNumber: 1 });
CustomerSchema.index({ smartCardNumber: 1 });
CustomerSchema.index({ panNumber: 1 });

export const Customer = createTenantModel('Customer', mongoose.model<ICustomer>('Customer', CustomerSchema));
