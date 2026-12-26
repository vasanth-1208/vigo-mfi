import mongoose, { Schema, Document } from 'mongoose';
import { registerTenantSchema } from '../config/tenantContext';

export interface IBranchCurrentAccount {
  _id?: mongoose.Types.ObjectId;
  label: string;
  accountNumber: string;
  balance: number;
}

export interface IBranchCardConfig {
  orgTitle: string;
  headOfficeLabel: string;
  headOfficeValue: string;
  branchLabel: string;
  branchAddress: string;
  phoneLabel: string;
  phone: string;
  bookletTitle: string;
  aimTitle: string;
  aimText: string;
  pledgeTitle: string;
  pledgeItems: string[];
  insuranceLabel: string;
  customerSignLabel: string;
  guarantorSignLabel: string;
  rulesTitle: string;
  rulesItems: string[];
}

export const EMPTY_COLLECTION_CARD_CONFIG: IBranchCardConfig = {
  orgTitle: '',
  headOfficeLabel: '',
  headOfficeValue: '',
  branchLabel: '',
  branchAddress: '',
  phoneLabel: '',
  phone: '',
  bookletTitle: '',
  aimTitle: '',
  aimText: '',
  pledgeTitle: '',
  pledgeItems: [],
  insuranceLabel: '',
  customerSignLabel: '',
  guarantorSignLabel: '',
  rulesTitle: '',
  rulesItems: []
};

export interface IBranch extends Document {
  code: string;
  name: string;
  address: string;
  phone: string;
  currentAccountNumber: string;
  currentAccounts: IBranchCurrentAccount[];
  cashBalance: number;
  bankBalance: number;
  caUpdatedAt?: Date | null;
  manualCaUpdatedAt?: Date | null;
  cardConfig?: IBranchCardConfig;
  dbMode?: 'PRIMARY' | 'DEDICATED';
  mongoUriEncrypted?: string;
  dbHostMasked?: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const BranchCurrentAccountSchema = new Schema<IBranchCurrentAccount>(
  {
    label: { type: String, default: '', trim: true },
    accountNumber: { type: String, required: true, trim: true },
    balance: { type: Number, default: 0 }
  },
  { _id: true }
);

const BranchCardConfigSchema = new Schema<IBranchCardConfig>(
  {
    orgTitle: { type: String, default: '' },
    headOfficeLabel: { type: String, default: '' },
    headOfficeValue: { type: String, default: '' },
    branchLabel: { type: String, default: '' },
    branchAddress: { type: String, default: '' },
    phoneLabel: { type: String, default: '' },
    phone: { type: String, default: '' },
    bookletTitle: { type: String, default: '' },
    aimTitle: { type: String, default: '' },
    aimText: { type: String, default: '' },
    pledgeTitle: { type: String, default: '' },
    pledgeItems: { type: [String], default: () => [] },
    insuranceLabel: { type: String, default: '' },
    customerSignLabel: { type: String, default: '' },
    guarantorSignLabel: { type: String, default: '' },
    rulesTitle: { type: String, default: '' },
    rulesItems: { type: [String], default: () => [] }
  },
  { _id: false }
);

const BranchSchema: Schema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    address: { type: String, default: '' },
    phone: { type: String, default: '' },
    currentAccountNumber: { type: String, default: '', trim: true },
    currentAccounts: { type: [BranchCurrentAccountSchema], default: [] },
    cashBalance: { type: Number, default: 0 },
    bankBalance: { type: Number, default: 0 },
    caUpdatedAt: { type: Date, default: null },
    manualCaUpdatedAt: { type: Date, default: null },
    cardConfig: { type: BranchCardConfigSchema, default: () => ({ ...EMPTY_COLLECTION_CARD_CONFIG, pledgeItems: [], rulesItems: [] }) },
    dbMode: { type: String, enum: ['PRIMARY', 'DEDICATED'], default: 'PRIMARY' },
    mongoUriEncrypted: { type: String, default: '', select: false },
    dbHostMasked: { type: String, default: '' },
    active: { type: Boolean, default: true }
  },
  { timestamps: true }
);

export const Branch = mongoose.model<IBranch>('Branch', BranchSchema);
registerTenantSchema('Branch', BranchSchema);
