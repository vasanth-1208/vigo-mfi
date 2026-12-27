import mongoose, { Schema, Document } from 'mongoose';

export interface ISettings extends Document {
  branchId: mongoose.Types.ObjectId | null; // null for organization-wide default
  fuelPricePerLiter: number;
  fuelMileageKmPerLiter: number;
  fuelRatePerKm: number;
  earlySettlementTiers: Array<{
    minWeeks: number;
    maxWeeks: number;
    interestDiscountPercent: number;
    balanceInterestPercent: number;
  }>;
  docChargesPercent: number; // e.g. 6.0
  companyName: string;
  phone: string;
  address: string;
  expenseCategories?: string[];
  expenseCategoriesInitialized?: boolean;
  collectionCardTemplate?: Record<string, any> | null;
  lastDbBackup?: {
    exportedAt: Date;
    exportedByUsername: string;
    exportedByName: string;
    scope: 'ALL' | 'BRANCH';
    branchCode?: string;
    branchName?: string;
    totalDocs: number;
    sizeBytes: number;
    fileName: string;
  } | null;
  createdAt: Date;
  updatedAt: Date;
}

const SettingsSchema: Schema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
    fuelPricePerLiter: { type: Number, default: 0 },
    fuelMileageKmPerLiter: { type: Number, default: 0 },
    fuelRatePerKm: { type: Number, default: 0 },
    earlySettlementTiers: [
      {
        minWeeks: { type: Number },
        maxWeeks: { type: Number },
        interestDiscountPercent: { type: Number },
        balanceInterestPercent: { type: Number }
      }
    ],
    docChargesPercent: { type: Number, default: 6.0 },
    companyName: { type: String, default: 'VIGO Micro Finance' },
    phone: { type: String, default: '' },
    address: { type: String, default: 'Punjai Puliyampatti, Tamil Nadu' },
    expenseCategories: { type: [String], default: [] },
    expenseCategoriesInitialized: { type: Boolean, default: false },
    collectionCardTemplate: { type: Schema.Types.Mixed, default: null },
    lastDbBackup: { type: Schema.Types.Mixed, default: null }
  },
  { timestamps: true }
);

export const Settings = mongoose.model<ISettings>('Settings', SettingsSchema);
