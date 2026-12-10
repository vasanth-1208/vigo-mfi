import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ENV } from '../config/env';
import { setSecondaryConnection } from '../config/tenantContext';
import { app } from '../index';
import { Branch } from '../models/Branch';
import { User } from '../models/User';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';

let mongod: MongoMemoryServer;
let plBranchId: string;
let mdBranchId: string;
let mainAdminToken: string;
let managerToken: string;
let staffToken: string;
let staffId: string;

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

describe('Full System End-to-End Verification (All 19 Modules)', () => {
  const istTodayKey = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
  const todayNoonUtc = new Date(`${istTodayKey}T12:00:00.000Z`);
  const todayWeekday = DAY_NAMES_UTC[todayNoonUtc.getUTCDay()] || 'MONDAY';

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    setSecondaryConnection(null);

    const [plBranch, mdBranch] = await Branch.create([
      {
        name: 'Pollachi',
        code: 'PL',
        cashBalance: 100000,
        bankBalance: 25000,
        currentAccounts: [{ label: 'Primary A/C', accountNumber: '5020001234', balance: 25000 }]
      },
      { name: 'Madathukulam', code: 'MD', cashBalance: 50000, bankBalance: 10000 }
    ]);
    plBranchId = String(plBranch._id);
    mdBranchId = String(mdBranch._id);

    const pwHash = await bcrypt.hash('Pass@123', 10);
    const [mainAdmin, mgr, staff] = await Promise.all([
      User.create({ username: 'sys_admin', passwordHash: pwHash, name: 'System Admin', role: 'MAIN_ADMIN', branchId: null }),
      User.create({ username: 'sys_mgr', passwordHash: pwHash, name: 'PL Manager', role: 'BRANCH_MANAGER', branchId: plBranch._id }),
      User.create({ username: 'sys_staff', passwordHash: pwHash, name: 'PL Collector', role: 'COLLECTION_STAFF', branchId: plBranch._id })
    ]);

    staffId = String(staff._id);
    mainAdminToken = signToken(mainAdmin);
    managerToken = signToken(mgr);
    staffToken = signToken(staff);
  }, 180000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  it('1. Auth & Staff RBAC (login, /me, user CRUD, unauthenticated guard)', async () => {
    await request(app).get('/api/branches').expect(401);

    const setupRes = await request(app).get('/api/auth/setup-status').expect(200);
    expect(setupRes.body.isInitialized).toBe(true);

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'sys_admin', password: 'WrongPassword' })
      .expect(401);

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ username: 'sys_admin', password: 'Pass@123' })
      .expect(200);
    expect(loginRes.body.token).toBeTruthy();

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.token}`)
      .expect(200);
    expect(meRes.body.user.username).toBe('sys_admin');

    const createStaffRes = await request(app)
      .post('/api/users')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        username: 'temp_staff',
        password: 'Temp@123',
        name: 'Temp Officer',
        role: 'COLLECTION_STAFF',
        branchId: plBranchId
      })
      .expect(201);
    const tempUserId = createStaffRes.body.user._id || createStaffRes.body.user.id;

    await request(app)
      .put(`/api/users/${tempUserId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({ name: 'Temp Officer Updated' })
      .expect(200);

    await request(app)
      .delete(`/api/users/${tempUserId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
  });

  it('2. Branches & Loan Tiers (multi-branch CRUD, delete protection, loan tier slabs & calculation)', async () => {
    const tempBr = await request(app)
      .post('/api/branches')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({ code: 'TP', name: 'Temp Branch', address: 'Test Street', phone: '9000000001' })
      .expect(201);
    const tempBrId = tempBr.body.branch._id;

    await request(app)
      .get(`/api/branches/${tempBrId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    await request(app)
      .delete(`/api/branches/${tempBrId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    // Delete guard on active branch with users
    await request(app)
      .delete(`/api/branches/${plBranchId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(400);

    // Loan tiers CRUD & validation
    await request(app)
      .post('/api/loan-tiers')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        code: 'BAD_SUM',
        name: 'Bad Tier',
        principal: 10000,
        slabs: [{ fromWeek: 1, toWeek: 5, principal: 1000, interest: 100, savings: 0 }]
      })
      .expect(400);

    const tierRes = await request(app)
      .post('/api/loan-tiers')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({
        code: 'TEST10K',
        name: 'Test 10K Weekly',
        principal: 10000,
        docCharges: 200,
        slabs: [{ fromWeek: 1, toWeek: 10, principal: 1000, interest: 150, savings: 50 }]
      })
      .expect(201);
    const tierId = tierRes.body.tier._id;

    const listTiers = await request(app)
      .get('/api/loan-tiers')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(listTiers.body.tiers.some((t: any) => t.code === 'TEST10K')).toBe(true);

    await request(app)
      .put(`/api/loan-tiers/${tierId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({ name: 'Test 10K Updated', isActive: false })
      .expect(200);

    const calcRes = await request(app)
      .post('/api/loans/calculate')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({ principal: 10000, tenureWeeks: 10, productType: 'TEST10K', collectionDay: todayWeekday })
      .expect(200);
    expect(calcRes.body.calculation.schedule.length).toBe(10);

    await request(app)
      .delete(`/api/loan-tiers/${tierId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
  });

  it('3. Customers, Groups (Live/Closed/Overdue stats), Enquiries, Full Loan Lifecycle & Early Settlement Discount', async () => {
    // Customer create + duplicate phone check + update
    const cust1Res = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-branch-id', plBranchId)
      .send({ name: 'Borrower Alpha', phone: '9111111111', address: 'Main St', aadharNumber: '123412341234' })
      .expect(201);
    const cust1Id = cust1Res.body.customer._id;

    await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-branch-id', plBranchId)
      .send({ name: 'Duplicate Alpha', phone: '9111111111', address: 'Main St' })
      .expect(400);

    await request(app)
      .put(`/api/customers/${cust1Id}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({ area: 'Pollachi East' })
      .expect(200);

    const dupCheck = await request(app)
      .get('/api/customers/check-duplicate?phone=9111111111')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-branch-id', plBranchId)
      .expect(200);
    expect(dupCheck.body.exists).toBe(true);

    // Group create + detail + update
    const grpRes = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-branch-id', plBranchId)
      .send({ name: 'FULL SYS GRP', collectionDay: todayWeekday, area: 'Town', staffId, staffName: 'PL Collector' })
      .expect(201);
    const groupId = grpRes.body.group._id;

    // Loan Enquiry create & manager review
    const enqRes = await request(app)
      .post('/api/enquiries')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('x-branch-id', plBranchId)
      .send({ place: 'Town', membersCount: 3, name: 'Enquiry Lead', phone: '9222222222', amount: 20000 })
      .expect(201);
    const enqId = enqRes.body.enquiry._id;

    await request(app)
      .put(`/api/enquiries/${enqId}/review`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ status: 'APPROVED', managerRemarks: 'Field check verified OK' })
      .expect(200);

    // Full Loan Lifecycle: apply -> verify -> approve -> disburse -> settle with discount
    const applyRes = await request(app)
      .post('/api/loans/apply')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({ customerId: cust1Id, groupId, principal: 10000, tenureWeeks: 10 })
      .expect(201);
    const loanId = applyRes.body.loan._id;

    // Unpermitted COLLECTION_STAFF gets 403 on loans verify; Branch Manager succeeds (200)
    await request(app)
      .post(`/api/loans/${loanId}/verify`)
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        smartCardNumber: 'SC001',
        aadharNumber: '123412341234',
        voterIdNumber: 'ABC1234567',
        panNumber: 'ABCDE1234F',
        remarks: 'Verified in person'
      })
      .expect(403);

    await request(app)
      .post(`/api/loans/${loanId}/verify`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        smartCardNumber: 'SC001',
        aadharNumber: '123412341234',
        voterIdNumber: 'ABC1234567',
        panNumber: 'ABCDE1234F',
        remarks: 'Verified in person'
      })
      .expect(200);

    await request(app)
      .post(`/api/loans/${loanId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ remarks: 'Approved for disburse' })
      .expect(200);

    await request(app)
      .post(`/api/loans/${loanId}/disburse`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ disbursementDate: istTodayKey })
      .expect(200);

    const loanDetail = await request(app)
      .get(`/api/loans/${loanId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(loanDetail.body.loan.status).toBe('ACTIVE');
    expect(loanDetail.body.installments.length).toBe(10);

    // Early Settlement with discount
    const quoteRes = await request(app)
      .get(`/api/loans/${loanId}/settlement-quote`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(quoteRes.body.quote.outstandingTotal).toBeGreaterThan(10000);

    const settleRes = await request(app)
      .post(`/api/loans/${loanId}/settle`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ paymentMethod: 'CASH', discountAmount: 500, remarks: 'Early full closure' })
      .expect(200);
    expect(['CLOSED', 'SETTLED']).toContain(settleRes.body.loan.status);
    expect(settleRes.body.expense?.amount).toBe(500);

    const grpDetail = await request(app)
      .get(`/api/groups/${groupId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(grpDetail.body.group.status).toBe('CLOSED');
    expect(grpDetail.body.summary.totalLoans).toBe(1);
    expect(grpDetail.body.loans[0].status).toBe('SETTLED');
  });

  it('4. Collections Sheets (daily-sheet, weekly-sheet, record-group), Overdue Follow-ups, Expenses, Cashbook Ledger & Transfers', async () => {
    const cust2Res = await request(app)
      .post('/api/customers')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-branch-id', plBranchId)
      .send({ name: 'Borrower Beta', phone: '9333333333', address: 'Market Rd' })
      .expect(201);
    const cust2Id = cust2Res.body.customer._id;

    const grp2Res = await request(app)
      .post('/api/groups')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .set('x-branch-id', plBranchId)
      .send({ name: 'ROUTE COLL GRP', collectionDay: todayWeekday, area: 'West', staffId, staffName: 'PL Collector' })
      .expect(201);
    const grp2Id = grp2Res.body.group._id;

    const loan2 = await Loan.create({
      branchId: plBranchId,
      loanNumber: 'SYS-LN-COLL01',
      customerId: cust2Id,
      groupId: grp2Id,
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
      status: 'LIVE_OD',
      excludeFromCashbook: true,
      disbursedDate: new Date(todayNoonUtc.getTime() - 21 * 86400000),
      collectionDay: todayWeekday,
      assignedStaffId: staffId,
      assignedStaffName: 'PL Collector'
    });
    const [pastInst] = await Installment.create([
      {
        loanId: loan2._id,
        customerId: cust2Id,
        groupId: grp2Id,
        branchId: plBranchId,
        installmentNumber: 1,
        dueDate: new Date(todayNoonUtc.getTime() - 7 * 86400000),
        expectedAmount: 575,
        allocatedPrincipal: 500,
        allocatedInterest: 75,
        allocatedSavings: 0,
        paidAmount: 0,
        balanceAmount: 575,
        status: 'OVERDUE'
      },
      {
        loanId: loan2._id,
        customerId: cust2Id,
        groupId: grp2Id,
        branchId: plBranchId,
        installmentNumber: 2,
        dueDate: new Date(todayNoonUtc.getTime() + 7 * 86400000),
        expectedAmount: 575,
        allocatedPrincipal: 500,
        allocatedInterest: 75,
        allocatedSavings: 0,
        paidAmount: 0,
        balanceAmount: 575,
        status: 'PENDING'
      }
    ]);

    // Pending overdue register + FollowUp
    const pendingRes = await request(app)
      .get(`/api/pending?branchId=${plBranchId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(pendingRes.body.followUps.some((p: any) => String(p.loanId?._id || p.loanId) === String(loan2._id))).toBe(true);

    await request(app)
      .post('/api/pending/follow-up')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ loanId: String(loan2._id), branchId: plBranchId, remarks: 'Promised today', status: 'LIVE_OD' })
      .expect(403);

    await request(app)
      .post('/api/pending/follow-up')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ loanId: String(loan2._id), branchId: plBranchId, remarks: 'Promised today', status: 'LIVE_OD' })
      .expect(200);

    // Collections daily-sheet & weekly-sheet & record-group
    const dailySheet = await request(app)
      .get(`/api/collections/daily-sheet?branchId=${plBranchId}&weekday=${todayWeekday}&date=${istTodayKey}&mode=LIVE`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);
    expect(dailySheet.body.groups.some((g: any) => String(g.group?._id) === String(grp2Id))).toBe(true);

    await request(app)
      .get(`/api/collections/weekly-sheet?branchId=${plBranchId}&mode=LIVE`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);

    const recGrp = await request(app)
      .post('/api/collections/record-group')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ groupId: grp2Id, weekday: todayWeekday, paymentMethod: 'CASH', collectionDate: istTodayKey })
      .expect(201);
    expect(recGrp.body.totalAmount).toBe(575);
    const receiptNo = recGrp.body.payments[0]?.receiptNumber;
    expect(receiptNo).toBeTruthy();

    await request(app)
      .get(`/api/collections/receipt/${receiptNo}`)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(200);

    // Offline sync-batch conflict test (duplicate attempt on already-paid pastInst)
    const syncRes = await request(app)
      .post('/api/collections/sync-batch')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        items: [{
          clientMutationId: `offline-test-${Date.now()}`,
          loanId: String(loan2._id),
          installmentId: String(pastInst._id),
          amount: 575,
          expectedInstallmentBalance: 575,
          collectionDate: istTodayKey
        }]
      })
      .expect(200);
    expect(syncRes.body.results[0].status).toBe('CONFLICT');

    // Expenses submit -> approve -> delete
    const expCatRes = await request(app)
      .get('/api/expenses/categories')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(Array.isArray(expCatRes.body.categories)).toBe(true);

    await request(app)
      .post('/api/expenses')
      .set('Authorization', `Bearer ${staffToken}`)
      .set('x-branch-id', plBranchId)
      .send({ category: 'OFFICE RENT', amount: 1500, description: 'Electricity', paymentMethod: 'CASH', expenseDate: istTodayKey })
      .expect(403);

    const expCreate = await request(app)
      .post('/api/expenses')
      .set('Authorization', `Bearer ${managerToken}`)
      .set('x-branch-id', plBranchId)
      .send({ category: 'OFFICE RENT', amount: 1500, description: 'Electricity', paymentMethod: 'CASH', expenseDate: istTodayKey })
      .expect(201);
    const expId = expCreate.body.expense._id;
    expect(expCreate.body.expense.status).toBe('APPROVED');

    // Already-approved expense rejects duplicate /approve with 400
    await request(app)
      .put(`/api/expenses/${expId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(400);

    await request(app)
      .delete(`/api/expenses/${expId}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(200);

    // Cashbook adjustment + daily-ledger + export
    await request(app)
      .post('/api/cashbook/entry')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        branchId: plBranchId,
        type: 'CREDIT',
        accountType: 'CASH',
        category: 'PARTNER CAPITAL CONTRIBUTION',
        amount: 2000,
        description: 'Vault topup',
        transactionDate: istTodayKey
      })
      .expect(201);

    const ledgerRes = await request(app)
      .get(`/api/cashbook/daily-ledger?branchId=${plBranchId}&date=${istTodayKey}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(200);
    expect(ledgerRes.body.closingBalance).toBeGreaterThanOrEqual(0);

    const cbExport = await request(app)
      .get(`/api/cashbook/export?branchId=${plBranchId}&date=${istTodayKey}`)
      .set('Authorization', `Bearer ${managerToken}`)
      .expect(200);
    expect(cbExport.headers['content-type']).toContain('spreadsheetml.sheet');

    // Branch Transfer initiate -> receive
    const trfRes = await request(app)
      .post('/api/transfers')
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({ sourceBranchId: plBranchId, destinationBranchId: mdBranchId, amount: 3000, accountType: 'CASH', purpose: 'Liquidity' })
      .expect(201);
    await request(app)
      .post(`/api/transfers/${trfRes.body.transfer._id}/receive`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .send({ receivedDate: istTodayKey })
      .expect(200);
  });

  it('5. Reports (all JSON + Excel exports), Dashboard Metrics & Charts, Master Data, Notifications & Logs', async () => {
    const year = todayNoonUtc.getUTCFullYear();
    const month = todayNoonUtc.getUTCMonth() + 1;

    await request(app).get(`/api/reports/daily?branchId=${plBranchId}&date=${istTodayKey}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/daily/export?branchId=${plBranchId}&date=${istTodayKey}&mode=LIVE`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/weekly?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/weekly/export?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/monthly?branchId=${plBranchId}&year=${year}&month=${month}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/monthly/export?branchId=${plBranchId}&year=${year}&month=${month}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/pending-emi?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/pending-emi/export?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/profit-loss?branchId=${plBranchId}&allTime=true`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/reports/profit-loss/export?branchId=${plBranchId}&allTime=true`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get('/api/reports/branch-wise').set('Authorization', `Bearer ${mainAdminToken}`).expect(200);

    const dashMetrics = await request(app)
      .get(`/api/dashboard/metrics?branchId=${plBranchId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(dashMetrics.body.metrics.totalInterestDiscount).toBeGreaterThanOrEqual(500);
    expect(dashMetrics.body.metrics.totalInterestCollected).toBeGreaterThan(0);

    await request(app)
      .get(`/api/dashboard/charts?branchId=${plBranchId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);

    const mdStats = await request(app)
      .get(`/api/master-data/stats?branchId=${plBranchId}`)
      .set('Authorization', `Bearer ${mainAdminToken}`)
      .expect(200);
    expect(mdStats.body.stats.customers.total).toBeGreaterThanOrEqual(2);

    await request(app).get(`/api/master-data/customers?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/master-data/loans?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/master-data/groups?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/master-data/payments?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get(`/api/master-data/cash-transactions?branchId=${plBranchId}`).set('Authorization', `Bearer ${mainAdminToken}`).expect(200);

    await request(app).get('/api/notifications').set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
    await request(app).get('/api/logs').set('Authorization', `Bearer ${mainAdminToken}`).expect(200);
  });
});
