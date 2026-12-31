import mongoose, { Schema, Document } from 'mongoose';
import { createTenantModel } from '../config/tenantContext';

export type LoanStatus = 
  | 'DRAFT' 
  | 'SUBMITTED' 
  | 'PENDING_VERIFICATION'
  | 'VERIFIED'
  | 'APPROVED' 
  | 'REJECTED' 
  | 'DISBURSED' 
  | 'ACTIVE' 
  | 'LIVE_OD'
  | 'CLOSED_OD'
  | 'CLOSED' 
  | 'SETTLED'
  | 'BAD_DEBT';

export interface ILoanVerification {
  smartCardNumber: string;
  aadharNumber: string;
  voterIdNumber: string;
  panNumber: string;
  remarks: string;
  verifiedBy: mongoose.Types.ObjectId | null;
  verifiedByName: string;
  verifiedAt: Date | null;
  status: 'PENDING' | 'SUBMITTED' | 'APPROVED';
}

export interface ILoan extends Document {
  loanNumber: string;
  customerId: mongoose.Types.ObjectId;
  groupId: mongoose.Types.ObjectId;
  branchId: mongoose.Types.ObjectId;
  cycle: number;
  productType: string;
  principal: number;
  interestRate: number; // percentage
  interestAmount: number;
  docCharges: number;
  savingsAmount: number;
  totalPayable: number;
  tenureWeeks: number;
  repaymentFrequency: 'WEEKLY' | 'DAILY' | 'MONTHLY';
  disbursedDate: Date;
  status: LoanStatus;
  assignedStaffId: mongoose.Types.ObjectId | null;
  assignedStaffName: string;
  assignedAt: Date | null;
  transferType?: 'PERMANENT' | 'TEMPORARY';
  isTemporaryTransfer?: boolean;
  transferRemarks?: string;
  verification: ILoanVerification;
  approvedBy: mongoose.Types.ObjectId | null;
  approvedAt: Date | null;
  approvalRemarks: string;
  // Formal Loan Structure Fields
  loanCategory?: 'REGULAR' | 'SPECIAL';
  year?: number;
  month?: string;
  collectionDay?: string;
  loanDate?: Date;
  firstInstallmentDate?: Date | null;
  groupNo?: string;
  area?: string;
  groupName?: string;
  customerName?: string;
  guardianRelation?: 'W/O' | 'D/O' | 'S/O' | 'C/O' | '';
  spouseName?: string;
  nomineeName?: string;
  nomineeRelationship?: string;
  customerPhone?: string;
  nomineePhone?: string;
  weekSplit?: Array<{
    week: number;
    principal: number;
    interest: number;
    savings: number;
    total: number;
  }>;
  monthlyScheduleType?: 'DATE_OF_MONTH' | 'DAY_OF_WEEK_PATTERN';
  monthlyDayOfMonth?: number;
  monthlyWeekOrdinal?: number;
  monthlyWeekday?: string;
  outstandingPrincipal: number;
  outstandingInterest: number;
  outstandingTotal: number;
  totalPaid: number;
  earlySettlementDiscount: number;
  closedDate: Date | null;
  savingsReturned?: boolean;
  savingsReturnedDate?: Date | null;
  savingsReturnMethod?: string;
  savingsReturnCurrentAccountId?: mongoose.Types.ObjectId | null;
  savingsReturnRemarks?: string;
  savingsReturnedBy?: mongoose.Types.ObjectId | null;
  savingsReturnSource?: 'BRANCH_VAULT' | 'STAFF_HANDOVER' | null;
  excludeFromCashbook?: boolean;
  notes: string;
  createdAt: Date;
  updatedAt: Date;
}

const LoanSchema: Schema = new Schema(
  {
    loanNumber: { type: String, required: true, unique: true, uppercase: true, trim: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true },
    groupId: { type: Schema.Types.ObjectId, ref: 'Group', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    cycle: { type: Number, default: 1 },
    productType: { 
      type: String, 
      default: '' 
    },
    principal: { type: Number, required: true },
    interestRate: { type: Number, required: true },
    interestAmount: { type: Number, required: true },
    docCharges: { type: Number, default: 0 },
    savingsAmount: { type: Number, default: 0 },
    totalPayable: { type: Number, required: true },
    tenureWeeks: { type: Number, default: 32 },
    repaymentFrequency: { 
      type: String, 
      enum: ['WEEKLY', 'DAILY', 'MONTHLY'], 
      default: 'WEEKLY' 
    },
    disbursedDate: { type: Date, default: null },
    status: { 
      type: String, 
      enum: ['DRAFT', 'SUBMITTED', 'PENDING_VERIFICATION', 'VERIFIED', 'APPROVED', 'REJECTED', 'DISBURSED', 'ACTIVE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'], 
      default: 'ACTIVE' 
    },
    assignedStaffId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    assignedStaffName: { type: String, default: '' },
    assignedAt: { type: Date, default: null },
    transferType: { type: String, enum: ['PERMANENT', 'TEMPORARY'], default: 'PERMANENT' },
    isTemporaryTransfer: { type: Boolean, default: false },
    transferRemarks: { type: String, default: '' },
    verification: {
      smartCardNumber: { type: String, default: '', trim: true },
      aadharNumber: { type: String, default: '', trim: true },
      voterIdNumber: { type: String, default: '', trim: true },
      panNumber: { type: String, default: '', trim: true },
      remarks: { type: String, default: '' },
      verifiedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      verifiedByName: { type: String, default: '' },
      verifiedAt: { type: Date, default: null },
      status: { type: String, enum: ['PENDING', 'SUBMITTED', 'APPROVED'], default: 'PENDING' }
    },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    approvalRemarks: { type: String, default: '' },
    // Formal Loan Structure Fields
    loanCategory: { type: String, enum: ['REGULAR', 'SPECIAL'], default: 'REGULAR' },
    year: { type: Number, default: () => new Date().getFullYear() },
    month: { type: String, default: '' },
    collectionDay: { type: String, default: '' },
    loanDate: { type: Date, default: Date.now },
    firstInstallmentDate: { type: Date, default: null },
    groupNo: { type: String, default: '' },
    area: { type: String, default: '', trim: true },
    groupName: { type: String, default: '', trim: true },
    customerName: { type: String, default: '', trim: true },
    guardianRelation: { type: String, enum: ['', 'W/O', 'D/O', 'S/O', 'C/O'], default: '' },
    spouseName: { type: String, default: '', trim: true },
    nomineeName: { type: String, default: '', trim: true },
    nomineeRelationship: { type: String, default: '', trim: true },
    customerPhone: { type: String, default: '', trim: true },
    nomineePhone: { type: String, default: '', trim: true },
    weekSplit: [
      {
        week: { type: Number, required: true },
        principal: { type: Number, default: 0 },
        interest: { type: Number, default: 0 },
        savings: { type: Number, default: 0 },
        total: { type: Number, required: true }
      }
    ],
    monthlyScheduleType: { type: String, enum: ['DATE_OF_MONTH', 'DAY_OF_WEEK_PATTERN'], default: undefined },
    monthlyDayOfMonth: { type: Number, default: undefined },
    monthlyWeekOrdinal: { type: Number, default: undefined },
    monthlyWeekday: { type: String, default: undefined },
    outstandingPrincipal: { type: Number, default: 0 },
    outstandingInterest: { type: Number, default: 0 },
    outstandingTotal: { type: Number, default: 0 },
    totalPaid: { type: Number, default: 0 },
    earlySettlementDiscount: { type: Number, default: 0 },
    closedDate: { type: Date, default: null },
    savingsReturned: { type: Boolean, default: undefined },
    savingsReturnedDate: { type: Date, default: null },
    savingsReturnMethod: { type: String, default: '' },
    savingsReturnCurrentAccountId: { type: Schema.Types.ObjectId, default: null },
    savingsReturnRemarks: { type: String, default: '' },
    savingsReturnedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    savingsReturnSource: { type: String, enum: ['BRANCH_VAULT', 'STAFF_HANDOVER', null], default: null },
    excludeFromCashbook: { type: Boolean, default: false },
    notes: { type: String, default: '' }
  },

  { timestamps: true }
);

LoanSchema.index({ branchId: 1, savingsReturned: 1, status: 1 });
LoanSchema.index({ branchId: 1, disbursedDate: 1 });
LoanSchema.index({ branchId: 1, status: 1, disbursedDate: 1 });
LoanSchema.index({ branchId: 1, status: 1, collectionDay: 1 });
LoanSchema.index({ branchId: 1, assignedStaffId: 1, status: 1 });
LoanSchema.index({ customerId: 1, status: 1 });
LoanSchema.index({ customerId: 1, cycle: 1 });
LoanSchema.index({ groupId: 1, status: 1, disbursedDate: 1 });

export const Loan = createTenantModel('Loan', mongoose.model<ILoan>('Loan', LoanSchema));
