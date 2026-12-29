import mongoose, { Schema, Document } from 'mongoose';
import { registerTenantSchema } from '../config/tenantContext';

export type PartnerTransactionPurpose =
  | 'OPENING_BALANCE'
  | 'CAPITAL_CONTRIBUTION'
  | 'CAPITAL_WITHDRAWAL'
  | 'PROFIT_PAYOUT'
  | 'PARTNER_RELIEVING_SETTLEMENT'
  | 'INTERNAL_SHARE_TRANSFER';

export type PartnerTransactionDirection = 'INFLOW' | 'OUTFLOW' | 'TRANSFER';
export type PartnerPaymentChannel = 'CASH' | 'BANK' | 'LEDGER_ONLY';
export type PartnerTxSource = 'PARTNER_MODULE' | 'CASHBOOK_SYNC';

export interface IPartnerTransaction extends Document {
  partnerId: mongoose.Types.ObjectId;
  partnerName: string;
  counterpartyPartnerId?: mongoose.Types.ObjectId | null;
  counterpartyPartnerName: string;
  voucherNumber: string;
  transactionDate: Date;
  purpose: PartnerTransactionPurpose;
  direction: PartnerTransactionDirection;
  amount: number;
  paymentChannel: PartnerPaymentChannel;
  branchId?: mongoose.Types.ObjectId | null;
  branchName: string;
  currentAccountId: string;
  linkedCashTxId: string;
  linkedCashTenant: string;
  description: string;
  remarks: string;
  source: PartnerTxSource;
  createdBy?: mongoose.Types.ObjectId | null;
  createdByName: string;
  createdAt: Date;
  updatedAt: Date;
}

const PartnerTransactionSchema: Schema = new Schema(
  {
    partnerId: { type: Schema.Types.ObjectId, ref: 'Partner', required: true, index: true },
    partnerName: { type: String, required: true, trim: true },
    counterpartyPartnerId: { type: Schema.Types.ObjectId, ref: 'Partner', default: null },
    counterpartyPartnerName: { type: String, default: '', trim: true },
    voucherNumber: { type: String, required: true, trim: true, index: true },
    transactionDate: { type: Date, required: true, index: true },
    purpose: {
      type: String,
      enum: [
        'OPENING_BALANCE',
        'CAPITAL_CONTRIBUTION',
        'CAPITAL_WITHDRAWAL',
        'PROFIT_PAYOUT',
        'PARTNER_RELIEVING_SETTLEMENT',
        'INTERNAL_SHARE_TRANSFER'
      ],
      required: true,
      index: true
    },
    direction: {
      type: String,
      enum: ['INFLOW', 'OUTFLOW', 'TRANSFER'],
      required: true
    },
    amount: { type: Number, required: true, min: 0.01 },
    paymentChannel: {
      type: String,
      enum: ['CASH', 'BANK', 'LEDGER_ONLY'],
      default: 'CASH'
    },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
    branchName: { type: String, default: '', trim: true },
    currentAccountId: { type: String, default: '', trim: true },
    linkedCashTxId: { type: String, default: '', index: true },
    linkedCashTenant: { type: String, default: '' },
    description: { type: String, default: '', trim: true },
    remarks: { type: String, default: '', trim: true },
    source: {
      type: String,
      enum: ['PARTNER_MODULE', 'CASHBOOK_SYNC'],
      default: 'PARTNER_MODULE'
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    createdByName: { type: String, default: '' }
  },
  { timestamps: true }
);

PartnerTransactionSchema.index({ transactionDate: -1, createdAt: -1 });
PartnerTransactionSchema.index({ linkedCashTxId: 1, linkedCashTenant: 1 });

export const PartnerTransaction = mongoose.model<IPartnerTransaction>(
  'PartnerTransaction',
  PartnerTransactionSchema
);
registerTenantSchema('PartnerTransaction', PartnerTransactionSchema);
