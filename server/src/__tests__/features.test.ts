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
import { Denomination } from '../models/Denomination';
import { KmLog } from '../models/KmLog';

let mongod: MongoMemoryServer;
let plBranchId: string;
let mainAdminToken: string;
let managerPlToken: string;
let staff1Token: string;
let staff2Token: string;
let staff1Id: string;
let staff2Id: string;
let customerId: string;
let routeGroupId: string;

const DAY_NAMES_UTC = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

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

describe('Multi-CA, Reports Pending & Collector Logic, Post-Close Handover & KM Tracker', () => {
  const istTodayKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  const todayNoonUtc = new Date(`${istTodayKey}T12:00:00.000Z`);
  const todayWeekday = DAY_NAMES_UTC[todayNoonUtc.getUTCDay()] || 'MONDAY';
  const futureDueUtc = new Date(todayNoonUtc.getTime() + 14 * 86400000);
  const pastDueUtc = new Date(todayNoonUtc.getTime() - 14 * 86400000);
  const disbDateUtc = new Date(todayNoonUtc.getTime() - 35 * 86400000);

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    setSecondaryConnection(null);

    const plBranch = await Branch.create({
      name: 'Pollachi',
      code: 'PL',
      cashBalance: 50000,
      bankBalance: 0
    });
    plBranchId = String(plBranch._id);

    const [mainAdmin, managerPl, staff1, staff2] = await Promise.all([
      User.create({ username: 'admin_feat', passwordHash: 'hashed', name: 'Main Admin', role: 'MAIN_ADMIN', branchId: null }),
      User.create({ username: 'mgr_feat', passwordHash: 'hashed', name: 'PL Manager', role: 'BRANCH_MANAGER', branchId: plBranch._id }),
      User.create({ username: 'staff1_feat', passwordHash: 'hashed', name: 'Staff One', role: 'COLLECTION_STAFF', branchId: plBranch._id }),
      User.create({ username: 'staff2_feat', passwordHash: 'hashed', name: 'Staff Two', role: 'COLLECTION_STAFF', branchId: plBranch._id })
    ]);

    staff1Id = String(staff1._id);
    staff2Id = String(staff2._id);
    mainAdminToken = signToken(mainAdmin);
    managerPlToken = signToken(managerPl);
    staff1Token = signToken(staff1);
    staff2Token = signToken(staff2);

    const cust = await Customer.create({
      branchId: plBranchId,
      customerId: 'VIGO-PL-CUST-F01',
      name: 'Feature Borrower',
      phone: '9876500001',
      address: 'Pollachi Main'
    });
    customerId = String(cust._id);

    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 501,
      name: 'FEATURE ROUTE GRP',
      collectionDay: todayWeekday,
      staffId: staff1._id,
      staffName: 'Staff One',
      status: 'LIVE'
    });
    routeGroupId = String(grp._id);
  }, 180000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  it('supports multiple Current Accounts per branch, credits targeted CA on collection, and reverts on reversal', async () => {
    const updateRes = await request(app)
      .put(`/api/branches/${plBranchId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        currentAccounts: [
          { label: 'HDFC', accountNumber: '5020001111', balance: 1000 },
          { label: 'ICICI', accountNumber: '000405002222', balance: 500 }
        ]
      })
      .expect(200);

    expect(updateRes.body.branch.currentAccounts.length).toBe(2);
    expect(updateRes.body.branch.bankBalance).toBe(1500);
    expect(updateRes.body.branch.currentAccountNumber).toBe('5020001111');

    const hdfcCa = updateRes.body.branch.currentAccounts.find((c: any) => c.label === 'HDFC');
    const iciciCa = updateRes.body.branch.currentAccounts.find((c: any) => c.label === 'ICICI');
    expect(iciciCa?._id).toBeTruthy();

    const loanCa = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PL-LN-CA01',
      customerId,
      groupId: routeGroupId,
      principal: 5000,
      interestRate: 15,
      interestAmount: 750,
      totalPayable: 5750,
      tenureWeeks: 10,
      installmentAmount: 575,
      outstandingPrincipal: 5000,
      outstandingInterest: 750,
      outstandingTotal: 5750,
      totalPaid: 0,
      status: 'ACTIVE',
      disbursedDate: disbDateUtc,
      collectionDay: todayWeekday,
      assignedStaffId: staff1Id,
      assignedStaffName: 'Staff One'
    });

    const instCa = await Installment.create({
      loanId: loanCa._id,
      customerId,
      groupId: routeGroupId,
      branchId: plBranchId,
      installmentNumber: 1,
      dueDate: futureDueUtc,
      expectedAmount: 575,
      allocatedPrincipal: 500,
      allocatedInterest: 75,
      allocatedSavings: 0,
      paidAmount: 0,
      balanceAmount: 575,
      status: 'PENDING'
    });

    // Collect ₹575 into ICICI CA specifically
    const colRes = await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({
        loanId: String(loanCa._id),
        installmentId: String(instCa._id),
        amount: 575,
        paymentMethod: 'BANK_TRANSFER',
        currentAccountId: String(iciciCa._id),
        referenceNo: 'CA ICICI ****2222',
        collectionDate: istTodayKey
      })
      .expect(201);

    expect(String(colRes.body.payment.currentAccountId)).toBe(String(iciciCa._id));
    expect(colRes.body.payment.referenceNo).toBe('CA ICICI ****2222');

    const brAfterCollect: any = await Branch.findById(plBranchId).lean();
    const hdfcAfter = brAfterCollect.currentAccounts.find((c: any) => String(c._id) === String(hdfcCa._id));
    const iciciAfter = brAfterCollect.currentAccounts.find((c: any) => String(c._id) === String(iciciCa._id));
    expect(hdfcAfter.balance).toBe(1000);
    expect(iciciAfter.balance).toBe(1075);
    expect(brAfterCollect.bankBalance).toBe(2075);

    // Reverse collection and confirm ICICI balance reverts
    const reqRev = await request(app)
      .post('/api/collections/reversal-requests')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ paymentId: String(colRes.body.payment._id), reason: 'Test CA reversal' })
      .expect(201);

    await request(app)
      .post(`/api/collections/reversal-requests/${reqRev.body.request._id}/approve`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ reviewNotes: 'Approved revert' })
      .expect(200);

    const brAfterRevert: any = await Branch.findById(plBranchId).lean();
    const iciciReverted = brAfterRevert.currentAccounts.find((c: any) => String(c._id) === String(iciciCa._id));
    expect(iciciReverted.balance).toBe(500);
    expect(brAfterRevert.bankBalance).toBe(1500);

    // Clean up test loan/installment so it doesn't affect report counts below
    await Installment.deleteMany({ loanId: loanCa._id });
    await Loan.findByIdAndDelete(loanCa._id);
  });

  it('defaults Daily Report Pending Collections to LIVE, filters OVERDUE/ALL properly, excludes BAD_DEBT, and filters collectors by actual collecting user', async () => {
    const [loanLive, loanPaidByStaff2, loanClosedOd, loanBadDebt] = await Loan.create([
      {
        branchId: plBranchId,
        loanNumber: 'VIGO-PL-LN-R01',
        customerId,
        groupId: routeGroupId,
        principal: 4000,
        interestRate: 15,
        interestAmount: 600,
        totalPayable: 4600,
        tenureWeeks: 10,
        installmentAmount: 800,
        outstandingPrincipal: 4000,
        outstandingInterest: 600,
        outstandingTotal: 4600,
        totalPaid: 0,
        status: 'ACTIVE',
        disbursedDate: disbDateUtc,
        collectionDay: todayWeekday,
        assignedStaffId: staff1Id,
        assignedStaffName: 'Staff One'
      },
      {
        branchId: plBranchId,
        loanNumber: 'VIGO-PL-LN-R02',
        customerId,
        groupId: routeGroupId,
        principal: 4000,
        interestRate: 15,
        interestAmount: 600,
        totalPayable: 4600,
        tenureWeeks: 10,
        installmentAmount: 800,
        outstandingPrincipal: 4000,
        outstandingInterest: 600,
        outstandingTotal: 4600,
        totalPaid: 0,
        status: 'ACTIVE',
        disbursedDate: disbDateUtc,
        collectionDay: todayWeekday,
        assignedStaffId: staff1Id,
        assignedStaffName: 'Staff One'
      },
      {
        branchId: plBranchId,
        loanNumber: 'VIGO-PL-LN-R03',
        customerId,
        groupId: routeGroupId,
        principal: 4000,
        interestRate: 15,
        interestAmount: 600,
        totalPayable: 4600,
        tenureWeeks: 10,
        installmentAmount: 850,
        outstandingPrincipal: 850,
        outstandingInterest: 0,
        outstandingTotal: 850,
        totalPaid: 3750,
        status: 'CLOSED_OD',
        disbursedDate: disbDateUtc,
        collectionDay: todayWeekday,
        assignedStaffId: staff1Id,
        assignedStaffName: 'Staff One'
      },
      {
        branchId: plBranchId,
        loanNumber: 'VIGO-PL-LN-R04',
        customerId,
        groupId: routeGroupId,
        principal: 4000,
        interestRate: 15,
        interestAmount: 600,
        totalPayable: 4600,
        tenureWeeks: 10,
        installmentAmount: 750,
        outstandingPrincipal: 750,
        outstandingInterest: 0,
        outstandingTotal: 750,
        totalPaid: 3850,
        status: 'BAD_DEBT',
        disbursedDate: disbDateUtc,
        collectionDay: todayWeekday,
        assignedStaffId: staff1Id,
        assignedStaffName: 'Staff One'
      }
    ]);

    const [, instPaidTarget] = await Installment.create([
      {
        loanId: loanLive._id, customerId, groupId: routeGroupId, branchId: plBranchId,
        installmentNumber: 1, dueDate: todayNoonUtc, expectedAmount: 800,
        allocatedPrincipal: 700, allocatedInterest: 100, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 800, status: 'PENDING'
      },
      {
        loanId: loanPaidByStaff2._id, customerId, groupId: routeGroupId, branchId: plBranchId,
        installmentNumber: 1, dueDate: todayNoonUtc, expectedAmount: 800,
        allocatedPrincipal: 700, allocatedInterest: 100, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 800, status: 'PENDING'
      },
      {
        loanId: loanLive._id, customerId, groupId: routeGroupId, branchId: plBranchId,
        installmentNumber: 2, dueDate: futureDueUtc, expectedAmount: 800,
        allocatedPrincipal: 700, allocatedInterest: 100, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 800, status: 'PENDING'
      },
      {
        loanId: loanPaidByStaff2._id, customerId, groupId: routeGroupId, branchId: plBranchId,
        installmentNumber: 2, dueDate: futureDueUtc, expectedAmount: 800,
        allocatedPrincipal: 700, allocatedInterest: 100, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 800, status: 'PENDING'
      },
      {
        loanId: loanClosedOd._id, customerId, groupId: routeGroupId, branchId: plBranchId,
        installmentNumber: 10, dueDate: pastDueUtc, expectedAmount: 850,
        allocatedPrincipal: 850, allocatedInterest: 0, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 850, status: 'OVERDUE'
      },
      {
        loanId: loanBadDebt._id, customerId, groupId: routeGroupId, branchId: plBranchId,
        installmentNumber: 1, dueDate: todayNoonUtc, expectedAmount: 750,
        allocatedPrincipal: 750, allocatedInterest: 0, allocatedSavings: 0,
        paidAmount: 0, balanceAmount: 750, status: 'BAD_DEBT'
      }
    ]);

    // Staff 2 collects on loanPaidByStaff2 (which was assigned to Staff 1)
    await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${staff2Token}`)
      .send({
        loanId: String(loanPaidByStaff2._id),
        installmentId: String(instPaidTarget._id),
        amount: 800,
        paymentMethod: 'CASH',
        collectionDate: istTodayKey
      })
      .expect(201);

    // 1. Default Daily Report (omitted mode -> LIVE)
    const defaultRep = await request(app)
      .get(`/api/reports/daily?branchId=${plBranchId}&date=${istTodayKey}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    expect(defaultRep.body.pendingCollections.length).toBe(1);
    expect(defaultRep.body.pendingCollections[0].loanNumber).toBe('VIGO-PL-LN-R01');
    expect(defaultRep.body.pendingCollections[0].pendingAmount).toBe(800);

    // 2. OVERDUE mode -> ONLY CLOSED_OD loan
    const odRep = await request(app)
      .get(`/api/reports/daily?branchId=${plBranchId}&date=${istTodayKey}&mode=OVERDUE`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(odRep.body.pendingCollections.length).toBe(1);
    expect(odRep.body.pendingCollections[0].loanNumber).toBe('VIGO-PL-LN-R03');

    // 3. ALL mode -> LIVE + CLOSED_OD (excludes BAD_DEBT)
    const allRep = await request(app)
      .get(`/api/reports/daily?branchId=${plBranchId}&date=${istTodayKey}&mode=ALL`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(allRep.body.pendingCollections.map((p: any) => p.loanNumber).sort()).toEqual(['VIGO-PL-LN-R01', 'VIGO-PL-LN-R03']);

    // 4. Filter by Staff 1 -> must NOT include payment collected by Staff 2
    const staff1Rep = await request(app)
      .get(`/api/reports/daily?branchId=${plBranchId}&date=${istTodayKey}&staffId=${staff1Id}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(staff1Rep.body.payments.length).toBe(0);
    expect(staff1Rep.body.pendingCollections.length).toBe(1);

    // 5. Filter by Staff 2 -> includes payment collected by Staff 2 with collector name 'Staff Two'
    const staff2Rep = await request(app)
      .get(`/api/reports/daily?branchId=${plBranchId}&date=${istTodayKey}&staffId=${staff2Id}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(staff2Rep.body.payments.length).toBe(1);
    expect(staff2Rep.body.payments[0].collectorId?.name).toBe('Staff Two');
  });

  it('attributes staff handover to actual collector first and carries post-close collections into next day handover (and locks past-date denominations)', async () => {
    const day0 = new Date(todayNoonUtc.getTime() - 86400000).toISOString().split('T')[0];
    const day1 = new Date(todayNoonUtc.getTime() + 86400000).toISOString().split('T')[0];
    const day2 = new Date(todayNoonUtc.getTime() + 2 * 86400000).toISOString().split('T')[0];
    const day1Utc = new Date(`${day1}T12:00:00.000Z`);

    // Yesterday & earlier denominations cannot be altered
    await request(app)
      .post('/api/cashbook/denominations')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ branchId: plBranchId, date: day0, notes500: 1 })
      .expect(403);

    const loanHandover = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'VIGO-PL-LN-HO1',
      customerId,
      groupId: routeGroupId,
      principal: 5000,
      interestRate: 15,
      interestAmount: 750,
      totalPayable: 5750,
      tenureWeeks: 10,
      installmentAmount: 500,
      outstandingPrincipal: 5000,
      outstandingInterest: 750,
      outstandingTotal: 5750,
      totalPaid: 0,
      status: 'ACTIVE',
      disbursedDate: disbDateUtc,
      collectionDay: todayWeekday,
      assignedStaffId: staff1Id,
      assignedStaffName: 'Staff One'
    });

    await Installment.create([1, 2, 3, 4].map((num) => ({
      loanId: loanHandover._id,
      customerId,
      groupId: routeGroupId,
      branchId: plBranchId,
      installmentNumber: num,
      dueDate: new Date(day1Utc.getTime() + (num - 1) * 7 * 86400000),
      expectedAmount: 500,
      allocatedPrincipal: 450,
      allocatedInterest: 50,
      allocatedSavings: 0,
      paidAmount: 0,
      balanceAmount: 500,
      status: 'PENDING'
    })));

    // Staff 1 collects ₹1,000 before close; Staff 2 collects ₹500 on Staff 1's assigned loan
    await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ loanId: String(loanHandover._id), amount: 1000, paymentMethod: 'CASH', collectionDate: day1 })
      .expect(201);

    await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${staff2Token}`)
      .send({ loanId: String(loanHandover._id), amount: 500, paymentMethod: 'CASH', collectionDate: day1 })
      .expect(201);

    const day1DenomBefore = await request(app)
      .get(`/api/cashbook/denominations?branchId=${plBranchId}&date=${day1}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    expect(day1DenomBefore.body.staffExpectedCollections['STAFF ONE']?.total).toBe(1000);
    expect(day1DenomBefore.body.staffExpectedCollections['STAFF TWO']?.total).toBe(500);

    // Staff 1 submits denomination (₹1,000 = 2x ₹500) and Manager approves (sets closedAt)
    await request(app)
      .post('/api/cashbook/denominations')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({
        branchId: plBranchId,
        date: day1,
        staffOnly: true,
        staffDenominations: [{ staffName: 'Staff One', notes500: 2 }]
      })
      .expect(200);

    const approveRes = await request(app)
      .post('/api/cashbook/denominations/review')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ branchId: plBranchId, date: day1, staffName: 'Staff One', action: 'APPROVE' })
      .expect(200);

    const approvedStaff1Entry = approveRes.body.denomination.staffDenominations.find(
      (s: any) => s.staffName.toLowerCase() === 'staff one'
    );
    expect(approvedStaff1Entry.approvalStatus).toBe('APPROVED');
    expect(approvedStaff1Entry.closedAt).toBeTruthy();

    // Ensure post-close timestamp is strictly > closedAt, then Staff 1 collects ₹500 on Day 1
    await new Promise((r) => setTimeout(r, 60));

    await request(app)
      .post('/api/collections/record')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ loanId: String(loanHandover._id), amount: 500, paymentMethod: 'CASH', collectionDate: day1 })
      .expect(201);

    const day1DenomAfter = await request(app)
      .get(`/api/cashbook/denominations?branchId=${plBranchId}&date=${day1}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    expect(day1DenomAfter.body.staffExpectedCollections['STAFF ONE'].total).toBe(1000);
    expect(day1DenomAfter.body.staffExpectedCollections['STAFF ONE'].postCloseNextDayTotal).toBe(500);

    const day2Denom = await request(app)
      .get(`/api/cashbook/denominations?branchId=${plBranchId}&date=${day2}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    expect(day2Denom.body.staffExpectedCollections['STAFF ONE'].carriedForwardTotal).toBe(500);
    expect(day2Denom.body.staffExpectedCollections['STAFF ONE'].total).toBe(500);
  });

  it('tracks multiple KM trips per day, validates KM & rate, approves/rejects, and books Expense + Cashbook DEBIT on payout', async () => {
    const brBefore: any = await Branch.findById(plBranchId).lean();
    const cashBefore = brBefore.cashBalance || 0;

    // Invalid direct KM (<= 0) rejected; valid direct totalKm accepted
    await request(app)
      .post('/api/km-logs')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ branchId: plBranchId, date: istTodayKey, totalKm: 0 })
      .expect(400);

    // Invalid legacy KM (end <= start) rejected
    await request(app)
      .post('/api/km-logs')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ branchId: plBranchId, date: istTodayKey, startKm: 1000, endKm: 990 })
      .expect(400);

    // Multiple direct totalKm trips on same date
    const trip1Res = await request(app)
      .post('/api/km-logs')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ branchId: plBranchId, date: istTodayKey, totalKm: 40, routeNote: 'Morning Route' })
      .expect(201);
    expect(trip1Res.body.log.tripNumber).toBe(1);
    expect(trip1Res.body.log.totalKm).toBe(40);
    expect(trip1Res.body.log.status).toBe('PENDING');

    const trip2Res = await request(app)
      .post('/api/km-logs')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ branchId: plBranchId, date: istTodayKey, totalKm: 25, routeNote: 'Evening Recovery' })
      .expect(201);
    expect(trip2Res.body.log.tripNumber).toBe(2);
    expect(trip2Res.body.log.totalKm).toBe(25);

    const trip3Res = await request(app)
      .post('/api/km-logs')
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ branchId: plBranchId, date: istTodayKey, totalKm: 15, routeNote: 'Invalid Extra' })
      .expect(201);

    // Manager approves Trip 1 & Trip 2, rejects Trip 3
    await request(app)
      .post(`/api/km-logs/${trip1Res.body.log._id}/review`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ action: 'APPROVE' })
      .expect(200);

    await request(app)
      .post(`/api/km-logs/${trip2Res.body.log._id}/review`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ action: 'APPROVE' })
      .expect(200);

    const rejectRes = await request(app)
      .post(`/api/km-logs/${trip3Res.body.log._id}/review`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ action: 'REJECT', rejectionReason: 'Duplicate trip' })
      .expect(200);
    expect(rejectRes.body.log.status).toBe('REJECTED');

    // Payout requires explicit ratePerKm > 0
    await request(app)
      .post('/api/km-logs/pay')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ logIds: [trip1Res.body.log._id, trip2Res.body.log._id], ratePerKm: 0, paymentMethod: 'CASH' })
      .expect(400);

    // Pay 65 KM @ ₹4/km = ₹260
    const payRes = await request(app)
      .post('/api/km-logs/pay')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({
        logIds: [trip1Res.body.log._id, trip2Res.body.log._id],
        ratePerKm: 4,
        paymentMethod: 'CASH',
        paymentDate: istTodayKey
      })
      .expect(200);

    expect(payRes.body.totalPaidOut).toBe(260);
    expect(payRes.body.count).toBe(2);

    const paidTrip1: any = await KmLog.findById(trip1Res.body.log._id).lean();
    const paidTrip2: any = await KmLog.findById(trip2Res.body.log._id).lean();
    expect(paidTrip1.status).toBe('PAID');
    expect(paidTrip1.payoutAmount).toBe(160);
    expect(paidTrip2.status).toBe('PAID');
    expect(paidTrip2.payoutAmount).toBe(100);

    const expDoc: any = await Expense.findById(paidTrip1.expenseId).lean();
    expect(expDoc.category).toBe('FUEL & TRAVEL');
    expect(expDoc.status).toBe('APPROVED');
    expect(expDoc.amount).toBe(260);
    expect(expDoc.travelKM).toBe(65);
    expect(expDoc.fuelRate).toBe(4);

    const cashTx: any = await CashTransaction.findOne({ relatedEntityId: expDoc._id, relatedEntityType: 'EXPENSE' }).lean();
    expect(cashTx.type).toBe('DEBIT');
    expect(cashTx.accountType).toBe('CASH');
    expect(cashTx.amount).toBe(260);

    const brAfter: any = await Branch.findById(plBranchId).lean();
    expect(brAfter.cashBalance).toBe(cashBefore - 260);
  });

  it('computes dashboard todayExpected and todayShortfall from today LIVE route installments only (excluding crossed-date overdue)', async () => {
    const grp = await Group.create({
      branchId: plBranchId,
      groupCode: 599,
      name: 'DASH MATCH ROUTE',
      collectionDay: todayWeekday,
      staffId: staff1Id,
      staffName: 'Staff One',
      status: 'LIVE'
    });

    const [liveLoan, crossedOdLoan] = await Promise.all([
      Loan.create({
        loanNumber: 'VIGO-PL-LN-D01',
        customerId,
        groupId: grp._id,
        branchId: plBranchId,
        principal: 10000,
        interestRate: 20,
        interestAmount: 2000,
        totalPayable: 12000,
        tenureWeeks: 2,
        startDate: pastDueUtc,
        disbursedDate: disbDateUtc,
        status: 'ACTIVE',
        outstandingPrincipal: 850,
        outstandingInterest: 0,
        outstandingTotal: 850
      }),
      Loan.create({
        loanNumber: 'VIGO-PL-LN-D02',
        customerId,
        groupId: grp._id,
        branchId: plBranchId,
        principal: 10000,
        interestRate: 20,
        interestAmount: 2000,
        totalPayable: 12000,
        tenureWeeks: 1,
        startDate: pastDueUtc,
        disbursedDate: disbDateUtc,
        status: 'CLOSED_OD',
        outstandingPrincipal: 1200,
        outstandingInterest: 0,
        outstandingTotal: 1200
      })
    ]);

    await Installment.create([
      {
        loanId: liveLoan._id,
        customerId,
        groupId: grp._id,
        branchId: plBranchId,
        installmentNumber: 1,
        dueDate: todayNoonUtc,
        expectedAmount: 850,
        paidAmount: 250,
        paidDate: todayNoonUtc,
        balanceAmount: 600,
        allocatedPrincipal: 850,
        allocatedInterest: 0,
        allocatedSavings: 0,
        status: 'PARTIAL'
      },
      {
        loanId: liveLoan._id,
        customerId,
        groupId: grp._id,
        branchId: plBranchId,
        installmentNumber: 2,
        dueDate: futureDueUtc,
        expectedAmount: 250,
        paidAmount: 0,
        balanceAmount: 250,
        allocatedPrincipal: 250,
        allocatedInterest: 0,
        allocatedSavings: 0,
        status: 'PENDING'
      },
      {
        loanId: crossedOdLoan._id,
        customerId,
        groupId: grp._id,
        branchId: plBranchId,
        installmentNumber: 1,
        dueDate: pastDueUtc,
        expectedAmount: 1200,
        paidAmount: 0,
        balanceAmount: 1200,
        allocatedPrincipal: 1200,
        allocatedInterest: 0,
        allocatedSavings: 0,
        status: 'OVERDUE'
      }
    ]);

    const [sheetRes, dashRes] = await Promise.all([
      request(app)
        .get(`/api/collections/daily-sheet?branchId=${plBranchId}&weekday=${todayWeekday}&date=${istTodayKey}&mode=LIVE&refresh=true`)
        .set('Authorization', `Bearer ${managerPlToken}`)
        .expect(200),
      request(app)
        .get(`/api/dashboard/metrics?branchId=${plBranchId}&refresh=true`)
        .set('Authorization', `Bearer ${managerPlToken}`)
        .expect(200)
    ]);

    const sheetExpected = (sheetRes.body.groups || []).reduce((s: number, g: any) => s + Number(g.expectedTotal || 0), 0);
    const sheetRemaining = (sheetRes.body.groups || []).reduce((s: number, g: any) => s + Number(g.remainingDue || 0), 0);

    expect(dashRes.body.metrics.todayExpected).toBe(sheetExpected);
    expect(dashRes.body.metrics.todayShortfall).toBe(sheetRemaining);
    expect(dashRes.body.metrics.totalOverdueClosed).toBeGreaterThanOrEqual(1200);
    expect(
      dashRes.body.metrics.totalOverdueLive +
      dashRes.body.metrics.totalOverdueClosed +
      dashRes.body.metrics.totalOverdueBadDebt
    ).toBe(dashRes.body.metrics.totalOverdue);
  });

  it('Reloan Pipeline: filters closed + <=10 weeks left & enforces Manager+ mark/unhide No Reloan', async () => {
    const [closedCust, finishingCust, farCust] = await Customer.insertMany([
      {
        customerId: 'REL-CUST-CLOSED',
        name: 'Reloan Closed Borrower',
        phone: '9999000011',
        branchId: plBranchId,
        activeGroupId: routeGroupId,
        status: 'ACTIVE'
      },
      {
        customerId: 'REL-CUST-FINISHING',
        name: 'Reloan Finishing Borrower',
        phone: '9999000012',
        branchId: plBranchId,
        activeGroupId: routeGroupId,
        status: 'ACTIVE'
      },
      {
        customerId: 'REL-CUST-FAR',
        name: 'Reloan Far Borrower',
        phone: '9999000013',
        branchId: plBranchId,
        activeGroupId: routeGroupId,
        status: 'ACTIVE'
      }
    ]);

    const baseDate = new Date();
    const [closedLoan, finishingLoan, farLoan] = await Loan.insertMany([
      {
        loanNumber: 'REL-LN-CLOSED',
        customerId: closedCust._id,
        groupId: routeGroupId,
        branchId: plBranchId,
        assignedStaffId: staff1Id,
        assignedStaffName: 'Staff One',
        collectionDay: 'MONDAY',
        principal: 20000,
        interestRate: 20,
        interestAmount: 4000,
        documentCharge: 400,
        savingsPerWeek: 50,
        totalSavingsExpected: 500,
        tenureWeeks: 10,
        totalPayable: 24500,
        totalPaid: 24500,
        outstandingTotal: 0,
        status: 'CLOSED',
        startDate: new Date(Date.now() - 80 * 86400000),
        disbursedDate: new Date(Date.now() - 80 * 86400000),
        lastPaymentDate: baseDate,
        cycle: 1,
        productType: 'W20_20000'
      },
      {
        loanNumber: 'REL-LN-FINISH',
        customerId: finishingCust._id,
        groupId: routeGroupId,
        branchId: plBranchId,
        assignedStaffId: staff1Id,
        assignedStaffName: 'Staff One',
        collectionDay: 'MONDAY',
        principal: 15000,
        interestRate: 20,
        interestAmount: 3000,
        documentCharge: 300,
        savingsPerWeek: 50,
        totalSavingsExpected: 500,
        tenureWeeks: 10,
        totalPayable: 18500,
        totalPaid: 12950,
        outstandingTotal: 5550,
        status: 'ACTIVE',
        startDate: new Date(Date.now() - 50 * 86400000),
        disbursedDate: new Date(Date.now() - 50 * 86400000),
        lastPaymentDate: baseDate,
        cycle: 2,
        productType: 'W15_15000'
      },
      {
        loanNumber: 'REL-LN-FAR',
        customerId: farCust._id,
        groupId: routeGroupId,
        branchId: plBranchId,
        assignedStaffId: staff1Id,
        assignedStaffName: 'Staff One',
        collectionDay: 'MONDAY',
        principal: 25000,
        interestRate: 20,
        interestAmount: 5000,
        documentCharge: 500,
        savingsPerWeek: 50,
        totalSavingsExpected: 600,
        tenureWeeks: 12,
        totalPayable: 30600,
        totalPaid: 0,
        outstandingTotal: 30600,
        status: 'ACTIVE',
        startDate: baseDate,
        disbursedDate: baseDate,
        cycle: 1,
        productType: 'W25_25000'
      }
    ]);

    const instDocs: any[] = [];
    for (let i = 1; i <= 10; i++) {
      instDocs.push({
        loanId: closedLoan._id,
        customerId: closedCust._id,
        groupId: routeGroupId,
        branchId: plBranchId,
        installmentNumber: i,
        dueDate: new Date(Date.now() - (11 - i) * 7 * 86400000),
        expectedAmount: 2450,
        paidAmount: 2450,
        balanceAmount: 0,
        allocatedPrincipal: 2000,
        allocatedInterest: 400,
        allocatedSavings: 50,
        status: 'PAID',
        paidDate: baseDate
      });
    }
    for (let i = 1; i <= 10; i++) {
      const isPaid = i <= 7;
      instDocs.push({
        loanId: finishingLoan._id,
        customerId: finishingCust._id,
        groupId: routeGroupId,
        branchId: plBranchId,
        installmentNumber: i,
        dueDate: new Date(Date.now() + (i - 7) * 7 * 86400000),
        expectedAmount: 1850,
        paidAmount: isPaid ? 1850 : 0,
        balanceAmount: isPaid ? 0 : 1850,
        allocatedPrincipal: 1500,
        allocatedInterest: 300,
        allocatedSavings: 50,
        status: isPaid ? 'PAID' : 'PENDING',
        paidDate: isPaid ? baseDate : null
      });
    }
    for (let i = 1; i <= 12; i++) {
      instDocs.push({
        loanId: farLoan._id,
        customerId: farCust._id,
        groupId: routeGroupId,
        branchId: plBranchId,
        installmentNumber: i,
        dueDate: new Date(Date.now() + i * 7 * 86400000),
        expectedAmount: 2550,
        paidAmount: 0,
        balanceAmount: 2550,
        allocatedPrincipal: 2083,
        allocatedInterest: 417,
        allocatedSavings: 50,
        status: 'PENDING'
      });
    }
    await Installment.insertMany(instDocs);

    // 1. Staff can view eligible reloans (default maxWeeks=10)
    const staffListRes = await request(app)
      .get(`/api/reloans?branchId=${plBranchId}`)
      .set('Authorization', `Bearer ${staff1Token}`)
      .expect(200);

    const eligibleCustIds = (staffListRes.body.records || []).map((r: any) => String(r.customer._id));
    expect(eligibleCustIds).toContain(String(closedCust._id));
    expect(eligibleCustIds).toContain(String(finishingCust._id));
    expect(eligibleCustIds).not.toContain(String(farCust._id));

    const finishingRow = (staffListRes.body.records || []).find((r: any) => String(r.customer._id) === String(finishingCust._id));
    expect(finishingRow?.balanceWeeks).toBe(3);
    expect(finishingRow?.stage).toBe('FINISHING');

    // 2. Collection staff cannot mark No-Reloan (403)
    await request(app)
      .patch(`/api/reloans/customers/${finishingCust._id}/no-reloan`)
      .set('Authorization', `Bearer ${staff1Token}`)
      .send({ noReloan: true, reason: 'Unauthorized attempt' })
      .expect(403);

    // 3. Branch Manager marks No-Reloan -> moves from ELIGIBLE to HIDDEN
    const hideRes = await request(app)
      .patch(`/api/reloans/customers/${finishingCust._id}/no-reloan`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ noReloan: true, reason: 'Frequent delay in last cycle' })
      .expect(200);
    expect(hideRes.body.customer.noReloan).toBe(true);
    expect(hideRes.body.customer.noReloanReason).toBe('Frequent delay in last cycle');

    const afterHideEligible = await request(app)
      .get(`/api/reloans?branchId=${plBranchId}&view=ELIGIBLE`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .expect(200);
    expect((afterHideEligible.body.records || []).some((r: any) => String(r.customer._id) === String(finishingCust._id))).toBe(false);

    const hiddenListRes = await request(app)
      .get(`/api/reloans?branchId=${plBranchId}&view=HIDDEN`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .expect(200);
    expect((hiddenListRes.body.records || []).some((r: any) => String(r.customer._id) === String(finishingCust._id))).toBe(true);

    // 4. Branch Manager unhides -> restores to ELIGIBLE
    const unhideRes = await request(app)
      .patch(`/api/reloans/customers/${finishingCust._id}/no-reloan`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({ noReloan: false })
      .expect(200);
    expect(unhideRes.body.customer.noReloan).toBe(false);

    const restoredRes = await request(app)
      .get(`/api/reloans?branchId=${plBranchId}&view=ELIGIBLE`)
      .set('Authorization', `Bearer ${managerPlToken}`)
      .expect(200);
    expect((restoredRes.body.records || []).some((r: any) => String(r.customer._id) === String(finishingCust._id))).toBe(true);
  });

  it('Loan Creation enforces mandatory Customer Phone, Nominee, and Aadhaar fields on create-manager-loan', async () => {
    const failRes = await request(app)
      .post('/api/loans/create-manager-loan')
      .set('Authorization', `Bearer ${managerPlToken}`)
      .send({
        branchId: plBranchId,
        customerName: 'Incomplete Customer',
        area: 'Puliyampatti',
        loanAmount: 10000,
        noOfWeeks: 10
      })
      .expect(400);
    expect(failRes.body.message).toContain('Customer Phone No');
    expect(failRes.body.message).toContain('Nominee Name');
    expect(failRes.body.message).toContain('Aadhaar Number');
  });
});
