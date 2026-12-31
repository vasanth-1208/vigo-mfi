import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export type PaymentMethod = 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'DISCOUNT' | 'SETTLEMENT';

export interface IPaymentAllocation {
  installmentId: mongoose.Types.ObjectId;
  installmentNumber: number;
  amount: number;
  principalPortion: number;
  interestPortion: number;
  savingsPortion: number;
}

export interface IPaymentWaivedInstallment {
  installmentId: mongoose.Types.ObjectId;
  installmentNumber: number;
  waivedAmount: number;
  prevPaidDate?: Date | null;
}

export interface IPaymentLocation {
  lat: number;
  lng: number;
  accuracy?: number;
  capturedAt?: Date | null;
  isCachedFallback?: boolean;
}

export interface IPayment extends Document {
  receiptNumber: string;
  clientMutationId?: string;
  loanId: mongoose.Types.ObjectId;
  customerId: mongoose.Types.ObjectId;
  groupId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  collectorId: mongoose.Types.ObjectId | null;
  collectionLocation?: IPaymentLocation | null;
  paymentDate: Date;
  amount: number;
  paymentMethod: PaymentMethod;
  currentAccountId?: string;
  directToOfficeCa?: boolean;
  collectionSource?: 'STAFF_HANDOVER' | 'BRANCH_VAULT' | null;
  referenceNo: string;
  remarks: string;
  allocations: IPaymentAllocation[];
  waivedInstallments?: IPaymentWaivedInstallment[];
  isReversed: boolean;
  reversedBy: mongoose.Types.ObjectId | null;
  reversalReason: string;
  reversedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const PaymentSchema: Schema = new Schema(
  {
    receiptNumber: { type: String, required: true, unique: true, uppercase: true },
    clientMutationId: { type: String, unique: true, sparse: true },
    loanId: { type: Schema.Types.ObjectId, ref: 'Loan', required: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    groupId: { type: Schema.Types.ObjectId, ref: 'Group', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    collectorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    collectionLocation: {
      type: {
        lat: { type: Number },
        lng: { type: Number },
        accuracy: { type: Number },
        capturedAt: { type: Date },
        isCachedFallback: { type: Boolean }
      },
      _id: false,
      default: undefined
    },
    paymentDate: { type: Date, default: Date.now },
    amount: { type: Number, required: true },
    paymentMethod: { type: String, enum: ['CASH', 'UPI', 'BANK_TRANSFER', 'DISCOUNT', 'SETTLEMENT'], default: 'CASH' },
    currentAccountId: { type: String, default: '' },
    directToOfficeCa: { type: Boolean, default: false },
    collectionSource: { type: String, enum: ['STAFF_HANDOVER', 'BRANCH_VAULT'], default: null },
    referenceNo: { type: String, default: '' },
    remarks: { type: String, default: '' },
    allocations: [
      {
        installmentId: { type: Schema.Types.ObjectId, ref: 'Installment' },
        installmentNumber: { type: Number },
        amount: { type: Number },
        principalPortion: { type: Number, default: 0 },
        interestPortion: { type: Number, default: 0 },
        savingsPortion: { type: Number, default: 0 }
      }
    ],
    waivedInstallments: [
      {
        installmentId: { type: Schema.Types.ObjectId, ref: 'Installment' },
        installmentNumber: { type: Number },
        waivedAmount: { type: Number, default: 0 },
        prevPaidDate: { type: Date, default: null }
      }
    ],
    isReversed: { type: Boolean, default: false },
    reversedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reversalReason: { type: String, default: '' },
    reversedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

PaymentSchema.index({ branchId: 1, paymentDate: 1 });
PaymentSchema.index({ loanId: 1, paymentDate: 1 });
PaymentSchema.index({ groupId: 1, paymentDate: 1, isReversed: 1 });
PaymentSchema.index({ branchId: 1, isReversed: 1, paymentDate: -1 });

export const Payment = createTenantModel('Payment', mongoose.model<IPayment>('Payment', PaymentSchema));
