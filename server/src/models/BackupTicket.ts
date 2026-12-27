import mongoose, { Document, Schema } from 'mongoose';

export interface IBackupTicket extends Document {
  code: string;
  userId: mongoose.Types.ObjectId;
  tokenVersion: number;
  backupScope: 'ALL' | 'BRANCH';
  backupBranchId?: string | null;
  branchCode: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const BackupTicketSchema = new Schema<IBackupTicket>(
  {
    code: { type: String, required: true, unique: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenVersion: { type: Number, required: true, default: 1 },
    backupScope: { type: String, enum: ['ALL', 'BRANCH'], required: true },
    backupBranchId: { type: String, default: null },
    branchCode: { type: String, required: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } }
  },
  { timestamps: true }
);

export const BackupTicket = mongoose.model<IBackupTicket>('BackupTicket', BackupTicketSchema);
