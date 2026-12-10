import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ENV } from '../config/env';
import { setSecondaryConnection } from '../config/tenantContext';
import { app } from '../index';
import { Branch } from '../models/Branch';
import { User } from '../models/User';
import { Customer } from '../models/Customer';
import { Group } from '../models/Group';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Payment } from '../models/Payment';
import { CashTransaction } from '../models/CashTransaction';
import { Expense } from '../models/Expense';
import { CollectionDeletionRequest } from '../models/CollectionDeletionRequest';
import { AuditLog } from '../models/AuditLog';

let mongod: MongoMemoryServer;
let plBranchId: string;
let mdBranchId: string;
let mainAdminToken: string;
let branchAdminPlToken: string;
let managerPlToken: string;
let staffPlToken: string;
let staffMdToken: string;
let staffPlId: string;
let staffMdId: string;

const signToken = (user: any) =>
  jwt.sign(
    {
      id: String(user._id),
      username: user.username,
      name: user.name,
      role: user.role,
      branchId: user.branchId ? String(user.branchId) : null
    },
    ENV.JWT_SECRET,
    { expiresIn: '1h' }
  );

describe('Transfers, Collections Reversal Approval, Logs RBAC, Chat & Notifications', () => {
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    setSecondaryConnection(null);

    const plBranch = await Branch.create({ name: 'Punjai Puliyampatti', code: 'PP', cashBalance: 50000, bankBalance: 10000 });
    const mdBranch = await Branch.create({ name: 'Secondary Branch', code: 'XX', cashBalance: 40000, bankBalance: 10000 });
    plBranchId = String(plBranch._id);
    mdBranchId = String(mdBranch._id);

    const [mainAdmin, branchAdminPl, managerPl, staffPl, staffMd] = await Promise.all([
      User.create({ username: 'admin_test', passwordHash: 'hashed_pw', name: 'Main Admin', role: 'MAIN_ADMIN', branchId: null }),
      User.create({ username: 'badmin_pl', passwordHash: 'hashed_pw', name: 'PL Branch Admin', role: 'BRANCH_ADMIN', branchId: plBranch._id }),
      User.create({ username: 'mgr_pl', passwordHash: 'hashed_pw', name: 'PL Manager', role: 'BRANCH_MANAGER', branchId: plBranch._id }),
      User.create({ username: 'staff_pl', passwordHash: 'hashed_pw', name: 'PL Staff', role: 'COLLECTION_STAFF', branchId: plBranch._id }),
      User.create({ username: 'staff_md', passwordHash: 'hashed_pw', name: 'MD Staff', role: 'COLLECTION_STAFF', branchId: mdBranch._id })
    ]);

    staffPlId = String(staffPl._id);
    staffMdId = String(staffMd._id);
    mainAdminToken = signToken(mainAdmin);
    branchAdminPlToken = signToken(branchAdminPl);
    managerPlToken = signToken(managerPl);
    staffPlToken = signToken(staffPl);
    staffMdToken = signToken(staffMd);
  }, 180000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  it('submits collection deletion request, approves via Branch Manager, hard-deletes receipt, creates audit log, and restricts log delete strictly to Admin', async () => {
    const cust = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-9999',
      name: 'Test Borrower',
      phone: '9999999999',
      address: 'Punjai Puliyampatti Road'
    });
    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 999,
      name: 'TEST GROUP',
      collectionDay: 'THURSDAY',
      staffId: staffPlId,
      staffName: 'PL Staff'
    });
    const loan = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-9999',
      customerId: cust._id,
      groupId: grp._id,
      principal: 10000,
      interestRate: 15,
      interestAmount: 1500,
      totalPayable: 11500,
      tenureWeeks: 10,
      installmentAmount: 1150,
      outstandingPrincipal: 8850,
      outstandingInterest: 1500,
      outstandingTotal: 10350,
      totalPaid: 1150,
      status: 'ACTIVE',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff'
    });
    const inst = await Installment.create({
      loanId: loan._id,
      customerId: cust._id,
      groupId: grp._id,
      branchId: plBranchId,
      installmentNumber: 1,
      dueDate: new Date('2026-12-03T00:00:00.000Z'),
      expectedAmount: 1150,
      paidAmount: 1150,
      balanceAmount: 0,
      paidDate: new Date('2026-12-03T10:00:00.000Z'),
      status: 'PAID'
    });
    const payment = await Payment.create({
      receiptNumber: 'RCP-TEST-0001',
      loanId: loan._id,
      customerId: cust._id,
      groupId: grp._id,
      branchId: plBranchId,
      collectorId: staffPlId,
      amount: 1150,
      paymentDate: new Date('2026-12-03T10:00:00.000Z'),
      paymentMethod: 'CASH',
      allocations: [
        {
          installmentId: inst._id,
          amount: 1150,
          principalPortion: 1150,
          interestPortion: 0,
          savingsPortion: 0
        }
      ]
    });
    await CashTransaction.create({
      branchId: plBranchId,
      transactionDate: new Date('2026-12-03T10:00:00.000Z'),
      type: 'CREDIT',
      category: 'LOAN_COLLECTION',
      amount: 1150,
      accountType: 'CASH',
      description: 'Receipt RCP-TEST-0001 collection',
      relatedEntityType: 'COLLECTION',
      relatedEntityId: payment._id,
      runningBalance: 50000,
      createdById: staffPlId
    });

    // 1. Staff requests reversal
    const reqRes = await request(app)
      .post('/api/collections/reversal-requests')
      .set('Authorization', `Bearer ${staffPlToken}`)
      .send({ paymentId: String(payment._id), reason: 'Wrong entry amount' })
      .expect(201);

    const delReqId = reqRes.body.request._id;

    // 2. Branch Manager receives notification
    const mgrNotifRes = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .expect(200);
    expect(
      mgrNotifRes.body.notifications.some((n: any) => n.type === 'REVERSAL_REQUESTED' && n.relatedEntityId === String(delReqId))
    ).toBe(true);

    // 3. Collection Staff CANNOT approve (403)
    await request(app)
      .post(`/api/collections/reversal-requests/${delReqId}/approve`)
      .set('Authorization', `Bearer ${staffPlToken}`)
      .expect(403);

    // 4. Branch Manager approves -> Payment & CashTransaction hard deleted, Installment restored, AuditLog created
    const approveRes = await request(app)
      .post(`/api/collections/reversal-requests/${delReqId}/approve`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ reviewNotes: 'Verified with borrower' })
      .expect(200);

    expect(await Payment.findById(payment._id)).toBeNull();
    expect(await CashTransaction.findOne({ relatedEntityId: payment._id })).toBeNull();
    const restoredInst: any = await Installment.findById(inst._id).lean();
    expect(restoredInst.paidAmount).toBe(0);
    expect(restoredInst.balanceAmount).toBe(1150);

    const logId = approveRes.body.log._id;
    expect(approveRes.body.log.receiptNumber).toBe('RCP-TEST-0001');
    expect(approveRes.body.log.requestedByName).toBe('PL Staff');
    expect(approveRes.body.log.approvedByName).toBe('PL Manager');

    // 5. Branch Manager & Branch Admin CANNOT delete logs or reversal requests (Main Admin only -> 403)
    const mgrLogs = await request(app)
      .get('/api/logs')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .expect(200);
    expect(mgrLogs.body.logs.some((l: any) => String(l._id) === String(logId))).toBe(true);

    await request(app)
      .delete(`/api/logs/${logId}`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .expect(403);

    await request(app)
      .delete(`/api/logs/${logId}`)
      .set('Authorization', `Bearer ${branchAdminPlToken}`)
      .expect(403);

    await request(app)
      .delete(`/api/collections/reversal-requests/${delReqId}`)
      .set('Authorization', `Bearer ${branchAdminPlToken}`)
      .expect(403);

    // 6. Main Admin CAN delete log (200) -> removes BOTH AuditLog and CollectionDeletionRequest
    await request(app)
      .delete(`/api/logs/${logId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(await AuditLog.findById(logId)).toBeNull();
    expect(await CollectionDeletionRequest.findById(delReqId)).toBeNull();
  });

  it('creates transfer & reversal notifications, marks read, and keeps distinct branch-coded transfer IDs', async () => {
    const trfRes = await request(app)
      .post('/api/transfers')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        sourceBranchId: plBranchId,
        destinationBranchId: mdBranchId,
        amount: 5000,
        accountType: 'CASH',
        purpose: 'Test transfer'
      })
      .expect(201);
    expect(trfRes.body.transfer.transferNumber).toMatch(/^VIGO-PP-TRF-/);
    expect(trfRes.body.transfer.counterpartTransferNumber).toMatch(/^VIGO-XX-TRF-/);

    const mdNotifs = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(mdNotifs.body.notifications.some((n: any) => n.type === 'TRANSFER_INITIATED')).toBe(true);

    await request(app)
      .post('/api/notifications/mark-all-read')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    const mdNotifsAfter = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(mdNotifsAfter.body.notifications.filter((n: any) => !n.isLivePendingTransfer && !n.isRead).length).toBe(0);
  });

  it('sends Next Action Date follow-up notification to assigned staff, branch manager, branch admin, and main admin', async () => {
    const cust = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-8888',
      name: 'FollowUp Borrower',
      phone: '9888888888',
      address: 'Punjai Puliyampatti Center'
    });
    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 888,
      name: 'SUNRISE GROUP',
      collectionDay: 'FRIDAY',
      staffId: staffPlId,
      staffName: 'PL Staff'
    });
    const loan = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-8888',
      customerId: cust._id,
      groupId: grp._id,
      principal: 10000,
      interestRate: 15,
      interestAmount: 1500,
      totalPayable: 11500,
      tenureWeeks: 10,
      installmentAmount: 1150,
      outstandingPrincipal: 10000,
      outstandingInterest: 1500,
      outstandingTotal: 11500,
      status: 'LIVE_OD',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff',
      disbursementDate: new Date('2026-01-01T00:00:00Z'),
      firstDueDate: new Date('2026-01-09T00:00:00Z')
    });
    await Installment.create({
      loanId: loan._id,
      customerId: cust._id,
      groupId: grp._id,
      branchId: plBranchId,
      installmentNumber: 1,
      dueDate: new Date('2026-01-09T00:00:00Z'),
      expectedAmount: 1150,
      balanceAmount: 1150,
      status: 'OVERDUE'
    });

    await request(app)
      .post('/api/pending/follow-up')
    const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
    const todayIso = nowIst.toISOString().split('T')[0];
    const [tY, tM, tD] = todayIso.split('-');
    const todayDisplay = `${tD}-${tM}-${tY}`;

    const tomorrowIst = new Date(nowIst.getTime() + 24 * 3600 * 1000);
    const tomorrowIso = tomorrowIst.toISOString().split('T')[0];
    const [mY, mM, mD] = tomorrowIso.split('-');
    const tomorrowDisplay = `${mD}-${mM}-${mY}`;

    // 1. Tomorrow's Next Action Date should be scheduled for 12:00 AM IST tomorrow (NOT visible today)
    await request(app)
      .post('/api/pending/follow-up')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({
        id: String(loan._id),
        loanId: String(loan._id),
        branchId: plBranchId,
        pageKey: 'pending',
        remarks: `Next Action Date: ${tomorrowDisplay} - Promised tomorrow`,
        nextFollowUpDate: tomorrowIso,
        status: 'LIVE_OD'
      })
      .expect(200);

    const checkUserReceivesFollowUp = async (token: string, shouldReceive: boolean, expectedDateDisplay: string, expectedRemark: string) => {
      const res = await request(app)
        .get('/api/notifications')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const found = res.body.notifications.find(
        (n: any) =>
          n.type === 'FOLLOW_UP_ACTION' &&
          String(n.message || '').includes('FollowUp Borrower') &&
          String(n.message || '').includes('SUNRISE GROUP') &&
          String(n.message || '').includes('PL Staff') &&
          String(n.message || '').includes(expectedRemark) &&
          String(n.message || '').includes(expectedDateDisplay) &&
          String(n.message || '').includes('1,150')
      );
      expect(Boolean(found)).toBe(shouldReceive);
      if (shouldReceive) {
        expect(found.isRead).toBe(false);
      }
    };

    await Promise.all([
      checkUserReceivesFollowUp(staffPlToken, false, tomorrowDisplay, 'Promised tomorrow'),
      checkUserReceivesFollowUp(managerPlToken, false, tomorrowDisplay, 'Promised tomorrow'),
      checkUserReceivesFollowUp(mainAdminToken, false, tomorrowDisplay, 'Promised tomorrow')
    ]);

    // 2. Today's Next Action Date triggers immediately (12:00 AM IST today <= now), unread by default
    await request(app)
      .post('/api/pending/follow-up')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({
        id: String(loan._id),
        loanId: String(loan._id),
        branchId: plBranchId,
        pageKey: 'pending',
        remarks: `Next Action Date: ${todayDisplay} - Promised to pay on visit`,
        nextFollowUpDate: todayIso,
        status: 'LIVE_OD'
      })
      .expect(200);

    await Promise.all([
      checkUserReceivesFollowUp(staffPlToken, true, todayDisplay, 'Promised to pay on visit'),
      checkUserReceivesFollowUp(managerPlToken, true, todayDisplay, 'Promised to pay on visit'),
      checkUserReceivesFollowUp(branchAdminPlToken, true, todayDisplay, 'Promised to pay on visit'),
      checkUserReceivesFollowUp(mainAdminToken, true, todayDisplay, 'Promised to pay on visit'),
      checkUserReceivesFollowUp(staffMdToken, false, todayDisplay, 'Promised to pay on visit')
    ]);

    // 3. Only MAIN_ADMIN can delete notifications for all users
    const mainNotifsRes = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    const followUpNotif = mainNotifsRes.body.notifications.find((n: any) => n.type === 'FOLLOW_UP_ACTION');
    expect(followUpNotif).toBeTruthy();

    await request(app)
      .delete(`/api/notifications/${followUpNotif.id}/all`)
      .set('Authorization', `Bearer ${branchAdminPlToken}`)
      .expect(403);

    await request(app)
      .delete('/api/notifications/all')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .expect(403);

    await request(app)
      .delete(`/api/notifications/${followUpNotif.id}/all`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    // Verify deleted for ALL recipients (including assigned COLLECTION_STAFF)
    await Promise.all([
      checkUserReceivesFollowUp(staffPlToken, false, todayDisplay, 'Promised to pay on visit'),
      checkUserReceivesFollowUp(managerPlToken, false, todayDisplay, 'Promised to pay on visit'),
      checkUserReceivesFollowUp(branchAdminPlToken, false, todayDisplay, 'Promised to pay on visit'),
      checkUserReceivesFollowUp(mainAdminToken, false, todayDisplay, 'Promised to pay on visit')
    ]);
  });

  it('records full contractual collection without reducing interest and auto-creates an approved Interest Discount expense', async () => {
    const cust = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-7777',
      name: 'Settle Borrower',
      phone: '9777777777',
      address: 'Punjai Puliyampatti Town'
    });
    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 777,
      name: 'SETTLE GROUP',
      collectionDay: 'FRIDAY',
      staffId: staffPlId,
      staffName: 'PL Staff'
    });
    const loan = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-7777',
      customerId: cust._id,
      groupId: grp._id,
      principal: 2000,
      interestRate: 20,
      interestAmount: 400,
      savingsAmount: 0,
      totalPayable: 2400,
      tenureWeeks: 4,
      installmentAmount: 650,
      outstandingPrincipal: 1500,
      outstandingInterest: 250,
      outstandingTotal: 1750,
      totalPaid: 650,
      status: 'ACTIVE',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff'
    });
    await Installment.create([
      { loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId, installmentNumber: 1, dueDate: new Date('2026-11-01T00:00:00Z'), expectedAmount: 650, allocatedPrincipal: 500, allocatedInterest: 150, allocatedSavings: 0, paidAmount: 650, balanceAmount: 0, status: 'PAID' },
      { loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId, installmentNumber: 2, dueDate: new Date('2026-11-08T00:00:00Z'), expectedAmount: 650, allocatedPrincipal: 500, allocatedInterest: 150, allocatedSavings: 0, paidAmount: 0, balanceAmount: 650, status: 'PENDING' },
      { loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId, installmentNumber: 3, dueDate: new Date('2026-11-15T00:00:00Z'), expectedAmount: 600, allocatedPrincipal: 500, allocatedInterest: 100, allocatedSavings: 0, paidAmount: 0, balanceAmount: 600, status: 'PENDING' },
      { loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId, installmentNumber: 4, dueDate: new Date('2026-11-22T00:00:00Z'), expectedAmount: 500, allocatedPrincipal: 500, allocatedInterest: 0, allocatedSavings: 0, paidAmount: 0, balanceAmount: 500, status: 'PENDING' }
    ]);

    const branchBefore: any = await Branch.findById(plBranchId).lean();
    const cashBefore = Number(branchBefore?.cashBalance || 0);

    const res = await request(app)
      .post(`/api/loans/${loan._id}/settle`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        paymentMethod: 'CASH',
        discountAmount: 100,
        settlementAmount: 1650,
        remarks: 'Pre-close discount Rs.100'
      })
      .expect(200);

    // Full contractual amount collected (never reduced from Interest)
    expect(res.body.payment.amount).toBe(1750);
    const allocs = res.body.payment.allocations;
    const sumP = allocs.reduce((s: number, a: any) => s + a.principalPortion, 0);
    const sumI = allocs.reduce((s: number, a: any) => s + a.interestPortion, 0);
    expect(sumP).toBe(1500);
    expect(sumI).toBe(250);

    const updatedLoan: any = await Loan.findById(loan._id).lean();
    expect(updatedLoan.status).toBe('SETTLED');
    expect(updatedLoan.totalPaid).toBe(2400);
    expect(updatedLoan.earlySettlementDiscount).toBe(100);

    const inst2: any = await Installment.findOne({ loanId: loan._id, installmentNumber: 2 }).lean();
    const inst3: any = await Installment.findOne({ loanId: loan._id, installmentNumber: 3 }).lean();
    const inst4: any = await Installment.findOne({ loanId: loan._id, installmentNumber: 4 }).lean();
    expect(inst2.paidAmount).toBe(650);
    expect(inst3.paidAmount).toBe(600);
    expect(inst4.status).toBe('PAID');
    expect(inst4.paidAmount).toBe(500);

    // Auto-created Expense + Cashbook DEBIT for discount
    const exp: any = await Expense.findOne({ branchId: plBranchId, billRef: res.body.payment.receiptNumber }).lean();
    expect(exp).toBeTruthy();
    expect(exp.category).toBe('INTEREST_DISCOUNT');
    expect(exp.amount).toBe(100);
    expect(exp.status).toBe('APPROVED');

    const expCashTx: any = await CashTransaction.findOne({ branchId: plBranchId, relatedEntityType: 'EXPENSE', relatedEntityId: exp._id }).lean();
    expect(expCashTx).toBeTruthy();
    expect(expCashTx.type).toBe('DEBIT');
    expect(expCashTx.amount).toBe(100);

    // Net vault cash increase = 1750 - 100 = 1650
    const branchAfter: any = await Branch.findById(plBranchId).lean();
    expect(Number(branchAfter?.cashBalance || 0) - cashBefore).toBe(1650);
  });

  it('computes strict route-date Expected, Collected, and Remaining on Collections and parses Next Action Date from remarks', async () => {
    const cust1 = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-8801',
      name: 'OnDate Borrower',
      phone: '9888888801',
      address: 'Punjai Puliyampatti'
    });
    const cust2 = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-8802',
      name: 'OffDate Borrower',
      phone: '9888888802',
      address: 'Punjai Puliyampatti'
    });
    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 880,
      name: 'ROUTE MATH GROUP',
      collectionDay: 'THURSDAY',
      staffId: staffPlId,
      staffName: 'PL Staff'
    });
    const thursdayRouteDate = new Date(Date.now() + 5.5 * 3600 * 1000);
    // Find current week Thursday in IST to hit exact default date of ?weekday=THURSDAY
    const dayIdx = thursdayRouteDate.getUTCDay();
    const daysToThu = (4 - dayIdx + 7) % 7;
    const thuIst = new Date(thursdayRouteDate.getTime() + daysToThu * 24 * 3600 * 1000);
    const thuIso = thuIst.toISOString().split('T')[0];
    const thuDueUtc = new Date(`${thuIso}T00:00:00.000Z`);
    const prevDateUtc = new Date(thuDueUtc.getTime() - 2 * 24 * 3600 * 1000);

    const loan1 = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-8801',
      customerId: cust1._id,
      groupId: grp._id,
      principal: 1000,
      interestRate: 10,
      interestAmount: 100,
      savingsAmount: 0,
      totalPayable: 1100,
      tenureWeeks: 2,
      installmentAmount: 550,
      outstandingPrincipal: 1000,
      outstandingInterest: 100,
      outstandingTotal: 1100,
      totalPaid: 0,
      status: 'ACTIVE',
      disbursedDate: new Date(prevDateUtc.getTime() - 14 * 24 * 3600 * 1000),
      collectionDay: 'THURSDAY',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff'
    });
    const loan2 = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-8802',
      customerId: cust2._id,
      groupId: grp._id,
      principal: 1000,
      interestRate: 10,
      interestAmount: 100,
      savingsAmount: 0,
      totalPayable: 1100,
      tenureWeeks: 2,
      installmentAmount: 550,
      outstandingPrincipal: 500,
      outstandingInterest: 50,
      outstandingTotal: 550,
      totalPaid: 550,
      status: 'ACTIVE',
      disbursedDate: new Date(prevDateUtc.getTime() - 14 * 24 * 3600 * 1000),
      collectionDay: 'THURSDAY',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff'
    });

    await Installment.create([
      {
        loanId: loan1._id, customerId: cust1._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 1, dueDate: thuDueUtc, expectedAmount: 550,
        allocatedPrincipal: 500, allocatedInterest: 50, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 550, status: 'PENDING'
      },
      {
        loanId: loan2._id, customerId: cust2._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 1, dueDate: thuDueUtc, expectedAmount: 550,
        allocatedPrincipal: 500, allocatedInterest: 50, allocatedSavings: 0,
        paidAmount: 550, balanceAmount: 0, status: 'PAID', paidDate: prevDateUtc
      }
    ]);

    const sheetRes = await request(app)
      .get(`/api/collections/daily-sheet?weekday=THURSDAY&branchId=${plBranchId}&mode=ALL&date=${thuIso}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    const gRow = (sheetRes.body.groups || []).find((g: any) => String(g.group?._id) === String(grp._id));
    expect(gRow).toBeTruthy();
    // Both have Thursday dueDate (550 + 550 = 1100), loan2 paid off-date so collectedToday must be 0, loan1 unpaid so remainingDue = 550
    expect(gRow.expectedTotal).toBe(1100);
    expect(gRow.collectedToday).toBe(0);
    expect(gRow.remainingDue).toBe(550);
    const offMem = gRow.members.find((m: any) => String(m.loanId) === String(loan2._id));
    expect(offMem.routeExpected).toBe(550);
    expect(offMem.todayPaid).toBe(0);
    expect(offMem.routeRemaining).toBe(0);

    // Closed/Settled loan paid on an earlier date must NOT show up or inflate Expected Due on a later route date
    const custClosed = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-8803',
      name: 'Earlier Closed Borrower',
      phone: '9888888803',
      address: 'Punjai Puliyampatti'
    });
    const closedLoan = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-8803',
      customerId: custClosed._id,
      groupId: grp._id,
      principal: 1000,
      interestRate: 10,
      interestAmount: 100,
      savingsAmount: 0,
      totalPayable: 1100,
      tenureWeeks: 1,
      installmentAmount: 1100,
      outstandingPrincipal: 0,
      outstandingInterest: 0,
      outstandingTotal: 0,
      totalPaid: 1100,
      status: 'CLOSED',
      disbursedDate: new Date(prevDateUtc.getTime() - 14 * 24 * 3600 * 1000),
      closedDate: prevDateUtc,
      collectionDay: 'THURSDAY',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff'
    });
    await Installment.create({
      loanId: closedLoan._id, customerId: custClosed._id, groupId: grp._id, branchId: plBranchId,
      installmentNumber: 1, dueDate: thuDueUtc, expectedAmount: 1100,
      allocatedPrincipal: 1000, allocatedInterest: 100, allocatedSavings: 0,
      paidAmount: 1100, balanceAmount: 0, status: 'PAID', paidDate: prevDateUtc
    });

    const sheetAfterClosed = await request(app)
      .get(`/api/collections/daily-sheet?weekday=THURSDAY&branchId=${plBranchId}&mode=ALL&date=${thuIso}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-force-refresh', '1')
      .expect(200);
    const gRow2 = (sheetAfterClosed.body.groups || []).find((g: any) => String(g.group?._id) === String(grp._id));
    expect(gRow2.expectedTotal).toBe(1100);
    expect(gRow2.members.some((m: any) => String(m.loanId) === String(closedLoan._id))).toBe(false);

    // Partial payment ON Thursday (₹200) + remaining ₹350 paid LATER (Friday) -> Thursday Remaining Due must stay ₹350
    const instLoan1: any = await Installment.findOne({ loanId: loan1._id, installmentNumber: 1 });
    const laterDateUtc = new Date(thuDueUtc.getTime() + 2 * 24 * 3600 * 1000);
    await Payment.create([
      {
        receiptNumber: 'RCP-TEST-PT-1',
        loanId: loan1._id,
        customerId: cust1._id,
        groupId: grp._id,
        branchId: plBranchId,
        collectorId: staffPlId,
        paymentDate: thuDueUtc,
        amount: 200,
        paymentMethod: 'CASH',
        allocations: [{ installmentId: instLoan1._id, installmentNumber: 1, amount: 200, principalPortion: 200, interestPortion: 0, savingsPortion: 0 }]
      },
      {
        receiptNumber: 'RCP-TEST-PT-2',
        loanId: loan1._id,
        customerId: cust1._id,
        groupId: grp._id,
        branchId: plBranchId,
        collectorId: staffPlId,
        paymentDate: laterDateUtc,
        amount: 350,
        paymentMethod: 'CASH',
        allocations: [{ installmentId: instLoan1._id, installmentNumber: 1, amount: 350, principalPortion: 300, interestPortion: 50, savingsPortion: 0 }]
      }
    ]);
    await Installment.updateOne(
      { _id: instLoan1._id },
      { $set: { paidAmount: 550, balanceAmount: 0, status: 'PAID', paidDate: laterDateUtc } }
    );

    const sheetPit = await request(app)
      .get(`/api/collections/daily-sheet?weekday=THURSDAY&branchId=${plBranchId}&mode=ALL&date=${thuIso}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-force-refresh', '1')
      .expect(200);
    const gRow3 = (sheetPit.body.groups || []).find((g: any) => String(g.group?._id) === String(grp._id));
    expect(gRow3.expectedTotal).toBe(1100);
    expect(gRow3.collectedToday).toBe(200);
    expect(gRow3.remainingDue).toBe(350);
    const mLoan1 = gRow3.members.find((m: any) => String(m.loanId) === String(loan1._id));
    expect(mLoan1.routeExpected).toBe(550);
    expect(mLoan1.todayPaid).toBe(200);
    expect(mLoan1.routeRemaining).toBe(350);
  });

  it('combines LIVE route totals and OVERDUE (CLOSED_OD) arrears totals cleanly in mode=ALL', async () => {
    const custLive = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-8891',
      name: 'Combined Mode Live Customer',
      phone: '9888888891',
      address: 'Punjai Puliyampatti'
    });
    const custOd = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-8892',
      name: 'Combined Mode ClosedOD Customer',
      phone: '9888888892',
      address: 'Punjai Puliyampatti'
    });
    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 889,
      name: 'COMBINED LIVE OD GROUP',
      collectionDay: 'THURSDAY',
      staffId: staffPlId,
      staffName: 'PP Staff'
    });

    const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const todayNoon = new Date(`${todayIst}T12:00:00.000Z`);
    const dayOffsets: Record<string, number> = { SUNDAY: 0, MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6 };
    const dow = todayNoon.getUTCDay();
    const diffThu = dayOffsets['THURSDAY'] - dow;
    const thuDueUtc = new Date(todayNoon.getTime() + diffThu * 24 * 3600 * 1000);
    const thuIso = thuDueUtc.toISOString().slice(0, 10);
    const past1 = new Date(thuDueUtc.getTime() - 21 * 24 * 3600 * 1000);
    const past2 = new Date(thuDueUtc.getTime() - 14 * 24 * 3600 * 1000);

    const liveLoan = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-8891',
      customerId: custLive._id,
      groupId: grp._id,
      principal: 500,
      interestRate: 10,
      interestAmount: 50,
      savingsAmount: 0,
      totalPayable: 550,
      tenureWeeks: 1,
      installmentAmount: 550,
      outstandingPrincipal: 500,
      outstandingInterest: 50,
      outstandingTotal: 550,
      status: 'ACTIVE',
      disbursedDate: past2,
      collectionDay: 'THURSDAY',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PP Staff'
    });
    const odLoan = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-8892',
      customerId: custOd._id,
      groupId: grp._id,
      principal: 1000,
      interestRate: 10,
      interestAmount: 100,
      savingsAmount: 0,
      totalPayable: 1100,
      tenureWeeks: 2,
      installmentAmount: 550,
      outstandingPrincipal: 1000,
      outstandingInterest: 100,
      outstandingTotal: 1100,
      status: 'CLOSED_OD',
      disbursedDate: new Date(past1.getTime() - 7 * 24 * 3600 * 1000),
      collectionDay: 'THURSDAY',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PP Staff'
    });

    await Installment.create([
      {
        loanId: liveLoan._id, customerId: custLive._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 1, dueDate: thuDueUtc, expectedAmount: 550,
        allocatedPrincipal: 500, allocatedInterest: 50, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 550, status: 'PENDING'
      },
      {
        loanId: odLoan._id, customerId: custOd._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 1, dueDate: past1, expectedAmount: 550,
        allocatedPrincipal: 500, allocatedInterest: 50, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 550, status: 'OVERDUE'
      },
      {
        loanId: odLoan._id, customerId: custOd._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 2, dueDate: past2, expectedAmount: 550,
        allocatedPrincipal: 500, allocatedInterest: 50, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 550, status: 'OVERDUE'
      }
    ]);

    const [liveRes, odRes, allRes] = await Promise.all([
      request(app)
        .get(`/api/collections/daily-sheet?weekday=THURSDAY&branchId=${plBranchId}&mode=LIVE&date=${thuIso}`)
        .set('Authorization', `Bearer ${mainAdminToken}`)
        .set('x-force-refresh', '1')
        .expect(200),
      request(app)
        .get(`/api/collections/daily-sheet?weekday=THURSDAY&branchId=${plBranchId}&mode=OVERDUE&date=${thuIso}`)
        .set('Authorization', `Bearer ${mainAdminToken}`)
        .set('x-force-refresh', '1')
        .expect(200),
      request(app)
        .get(`/api/collections/daily-sheet?weekday=THURSDAY&branchId=${plBranchId}&mode=ALL&date=${thuIso}`)
        .set('Authorization', `Bearer ${mainAdminToken}`)
        .set('x-force-refresh', '1')
        .expect(200)
    ]);

    const liveGrp = (liveRes.body.groups || []).find((g: any) => String(g.group?._id) === String(grp._id));
    const odGrp = (odRes.body.groups || []).find((g: any) => String(g.group?._id) === String(grp._id));
    const allGrp = (allRes.body.groups || []).find((g: any) => String(g.group?._id) === String(grp._id));

    expect(liveGrp.expectedTotal).toBe(550);
    expect(liveGrp.remainingDue).toBe(550);
    expect(odGrp.expectedTotal).toBe(1100);
    expect(odGrp.remainingDue).toBe(1100);
    expect(allGrp.expectedTotal).toBe(1650);
    expect(allGrp.remainingDue).toBe(1650);
    expect(allGrp.members.map((m: any) => String(m.loanId))).toEqual([String(liveLoan._id), String(odLoan._id)]);
  });

  it('marks only current route installment on targetInstallmentOnly Mark Paid while keeping FIFO for Action modal', async () => {
    const cust = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-8901',
      name: 'CurrentWeek Overdue Borrower',
      phone: '9899998901',
      address: 'Punjai Puliyampatti'
    });
    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 890,
      name: 'CURRENT WEEK TARGET GROUP',
      collectionDay: 'MONDAY',
      staffId: staffPlId,
      staffName: 'PL Staff'
    });
    const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
    const diffToMon = nowIst.getUTCDay() === 0 ? -6 : 1 - nowIst.getUTCDay();
    const monIst = new Date(nowIst.getTime() + diffToMon * 24 * 3600 * 1000);
    const thuIso = monIst.toISOString().split('T')[0];
    const thuDueUtc = new Date(`${thuIso}T00:00:00.000Z`);
    const prevOverdueDueUtc = new Date(thuDueUtc.getTime() - 14 * 24 * 3600 * 1000);

    const loan = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-8901',
      customerId: cust._id,
      groupId: grp._id,
      principal: 1500,
      interestRate: 16.67,
      interestAmount: 250,
      savingsAmount: 0,
      totalPayable: 1750,
      tenureWeeks: 3,
      installmentAmount: 500,
      outstandingPrincipal: 1500,
      outstandingInterest: 250,
      outstandingTotal: 1750,
      totalPaid: 0,
      status: 'LIVE_OD',
      disbursedDate: new Date(prevOverdueDueUtc.getTime() - 7 * 24 * 3600 * 1000),
      collectionDay: 'MONDAY',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff'
    });
    const nextWeekDueUtc = new Date(thuDueUtc.getTime() + 7 * 24 * 3600 * 1000);
    const [w1, w2] = await Installment.create([
      {
        loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 1, dueDate: prevOverdueDueUtc, expectedAmount: 750,
        allocatedPrincipal: 650, allocatedInterest: 100, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 750, status: 'OVERDUE'
      },
      {
        loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 2, dueDate: thuDueUtc, expectedAmount: 500,
        allocatedPrincipal: 450, allocatedInterest: 50, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 500, status: 'OVERDUE'
      },
      {
        loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 3, dueDate: nextWeekDueUtc, expectedAmount: 500,
        allocatedPrincipal: 400, allocatedInterest: 100, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 500, status: 'PENDING'
      }
    ]);

    // Before paying W2: displays W2 (current week ₹500), overdueWeeks=2, balanceDueUpToToday=1250
    const beforeSheet = await request(app)
      .get(`/api/collections/daily-sheet?weekday=MONDAY&branchId=${plBranchId}&mode=ALL&date=${thuIso}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-force-refresh', '1')
      .expect(200);
    const mBefore = (beforeSheet.body.groups || [])
      .find((g: any) => String(g.group?._id) === String(grp._id))
      ?.members?.find((m: any) => String(m.loanId) === String(loan._id));
    expect(mBefore.installmentNumber).toBe(2);
    expect(mBefore.expectedAmount).toBe(500);
    expect(mBefore.overdueWeeks).toBe(2);
    expect(mBefore.isCurrentPeriodPaid).toBe(false);
    expect(mBefore.balanceDueUpToToday).toBe(1250);

    // 1. Mark Paid targets ONLY W2 (current week), leaving overdue W1 untouched
    await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        loanId: String(loan._id),
        installmentId: String(w2._id),
        amount: 500,
        paymentMethod: 'CASH',
        collectionDate: thuIso,
        targetInstallmentOnly: true
      })
      .expect(201);

    const w1AfterMark: any = await Installment.findById(w1._id).lean();
    const w2AfterMark: any = await Installment.findById(w2._id).lean();
    expect(w1AfterMark.balanceAmount).toBe(750);
    expect(w1AfterMark.status).toBe('OVERDUE');
    expect(w2AfterMark.balanceAmount).toBe(0);
    expect(w2AfterMark.status).toBe('PAID');

    const afterMarkSheet = await request(app)
      .get(`/api/collections/daily-sheet?weekday=MONDAY&branchId=${plBranchId}&mode=ALL&date=${thuIso}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-force-refresh', '1')
      .expect(200);
    const mAfter = (afterMarkSheet.body.groups || [])
      .find((g: any) => String(g.group?._id) === String(grp._id))
      ?.members?.find((m: any) => String(m.loanId) === String(loan._id));
    expect(mAfter.isCurrentPeriodPaid).toBe(true);
    expect(mAfter.expectedAmount).toBe(0);
    expect(mAfter.overdueWeeks).toBe(1);
    expect(mAfter.installmentStatus).toBe('LIVE_OD');
    expect(mAfter.balanceDueUpToToday).toBe(750);

    // 2. Action modal collection (no targetInstallmentOnly) applies to remaining overdue W1 once W2 is paid
    await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        loanId: String(loan._id),
        installmentId: String(w2._id),
        amount: 750,
        paymentMethod: 'CASH',
        collectionDate: thuIso
      })
      .expect(201);
    const w1Final: any = await Installment.findById(w1._id).lean();
    expect(w1Final.status).toBe('PAID');
    expect(w1Final.balanceAmount).toBe(0);

    // 3. Entering > current-week amount inside Action pays current week FIRST, then overflows into prior overdue FIFO
    const loanOverflow = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-8902',
      customerId: cust._id,
      groupId: grp._id,
      principal: 1100,
      interestRate: 15,
      interestAmount: 150,
      savingsAmount: 0,
      totalPayable: 1250,
      tenureWeeks: 2,
      installmentAmount: 500,
      outstandingPrincipal: 1100,
      outstandingInterest: 150,
      outstandingTotal: 1250,
      totalPaid: 0,
      status: 'LIVE_OD',
      disbursedDate: new Date(prevOverdueDueUtc.getTime() - 7 * 24 * 3600 * 1000),
      collectionDay: 'MONDAY',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff'
    });
    const [ow1, ow2] = await Installment.create([
      {
        loanId: loanOverflow._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 1, dueDate: prevOverdueDueUtc, expectedAmount: 750,
        allocatedPrincipal: 650, allocatedInterest: 100, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 750, status: 'OVERDUE'
      },
      {
        loanId: loanOverflow._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 2, dueDate: thuDueUtc, expectedAmount: 500,
        allocatedPrincipal: 450, allocatedInterest: 50, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 500, status: 'OVERDUE'
      }
    ]);

    await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        loanId: String(loanOverflow._id),
        installmentId: String(ow2._id),
        amount: 900,
        paymentMethod: 'CASH',
        collectionDate: thuIso
      })
      .expect(201);

    const ow2After: any = await Installment.findById(ow2._id).lean();
    const ow1After: any = await Installment.findById(ow1._id).lean();
    expect(ow2After.status).toBe('PAID');
    expect(ow2After.balanceAmount).toBe(0);
    expect(ow1After.status).toBe('PARTIAL');
    expect(ow1After.paidAmount).toBe(400);
    expect(ow1After.balanceAmount).toBe(350);
  });

  it('records Savings Return Refund DEBIT in Cashbook Ledger when weekly or monthly loan closes on final payment and reverses cleanly', async () => {
    const cust = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PP-CUST-9910',
      name: 'Savings Closure Customer',
      phone: '9999109910',
      address: 'Pollachi'
    });
    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 991,
      name: 'SAVINGS CLOSURE GRP',
      collectionDay: 'MONTHLY',
      staffId: staffPlId,
      staffName: 'PL Staff'
    });
    const loan = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PP-LN-9910',
      customerId: cust._id,
      groupId: grp._id,
      principal: 2000,
      interestRate: 20,
      interestAmount: 400,
      savingsAmount: 200,
      totalPayable: 2600,
      tenureWeeks: 2,
      repaymentFrequency: 'MONTHLY',
      collectionDay: 'MONTHLY',
      installmentAmount: 1300,
      outstandingPrincipal: 1000,
      outstandingInterest: 200,
      outstandingTotal: 1300,
      totalPaid: 1300,
      status: 'ACTIVE',
      assignedStaffId: staffPlId,
      assignedStaffName: 'PL Staff'
    });
    const [m1, m2] = await Installment.create([
      {
        loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 1, dueDate: new Date('2026-11-05T00:00:00Z'), expectedAmount: 1300,
        allocatedPrincipal: 1000, allocatedInterest: 200, allocatedSavings: 100,
        paidAmount: 1300, balanceAmount: 0, status: 'PAID', paidDate: new Date('2026-11-05T12:00:00Z')
      },
      {
        loanId: loan._id, customerId: cust._id, groupId: grp._id, branchId: plBranchId,
        installmentNumber: 2, dueDate: new Date('2026-12-05T00:00:00Z'), expectedAmount: 1300,
        allocatedPrincipal: 1000, allocatedInterest: 200, allocatedSavings: 100,
        paidAmount: 0, balanceAmount: 1300, status: 'PENDING'
      }
    ]);
    expect(m1.status).toBe('PAID');

    const closeDate = '2026-12-05';
    const branchBefore: any = await Branch.findById(plBranchId).lean();
    const cashBefore = Number(branchBefore?.cashBalance || 0);

    const payRes = await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        loanId: String(loan._id),
        installmentId: String(m2._id),
        amount: 1300,
        paymentMethod: 'CASH',
        collectionDate: closeDate
      })
      .expect(201);

    const closedLoan: any = await Loan.findById(loan._id).lean();
    expect(closedLoan.status).toBe('CLOSED');
    expect(closedLoan.outstandingTotal).toBe(0);

    // Cashbook DEBIT entry recorded just like early settlement
    const refundTx: any = await CashTransaction.findOne({
      branchId: plBranchId,
      relatedEntityType: 'SETTLEMENT',
      relatedEntityId: loan._id,
      type: 'DEBIT'
    }).lean();
    expect(refundTx).toBeTruthy();
    expect(refundTx.amount).toBe(200);
    expect(refundTx.vNo).toBe('VIGO-PP-LN-9910');
    expect(refundTx.category).toContain('SAVINGS RETURN REFUND');

    // Net vault cash increases by 1300 collected - 200 savings refunded = 1100
    const branchAfterClose: any = await Branch.findById(plBranchId).lean();
    expect(Number(branchAfterClose?.cashBalance || 0) - cashBefore).toBe(1100);

    // Cashbook Daily Ledger displays the DEBIT entry with customer + group details
    const ledgerRes = await request(app)
      .get(`/api/cashbook/daily-ledger?branchId=${plBranchId}&date=${closeDate}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    const refundDebitRow = (ledgerRes.body.debits || []).find(
      (d: any) => String(d.vNo || '') === 'VIGO-PP-LN-9910' && String(d.category || '').includes('SAVINGS RETURN REFUND')
    );
    expect(refundDebitRow).toBeTruthy();
    expect(refundDebitRow.amount).toBe(200);
    expect(refundDebitRow.particulars).toContain('Savings Closure Customer');

    // Reversing final collection removes the Savings Return Refund CashTransaction and restores cash balance
    await request(app)
      .post(`/api/collections/reverse/${payRes.body.payment._id}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    const reopenedLoan: any = await Loan.findById(loan._id).lean();
    expect(reopenedLoan.status).not.toBe('CLOSED');
    const refundAfterReverse = await CashTransaction.findOne({
      branchId: plBranchId,
      relatedEntityType: 'SETTLEMENT',
      relatedEntityId: loan._id,
      type: 'DEBIT'
    }).lean();
    expect(refundAfterReverse).toBeNull();
    const branchAfterReverse: any = await Branch.findById(plBranchId).lean();
    expect(Number(branchAfterReverse?.cashBalance || 0)).toBe(cashBefore);
  });
});
