import { Router, Request, Response } from 'express';
import { Enquiry, IEnquiryMemberKYC } from '../models/Enquiry';
import { Counter } from '../models/Counter';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { attachBranchRef, findTenantForId, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import {
  validatePhone10,
  normalizeGuardianRelation,
  validateAadhaar12,
  validateSmartCard12,
  validatePan10,
  validateVoterId
} from '../utils/phoneValidation';
import { parseGeoLocation } from '../utils/locationParser';
import { withTenant, withPrimary } from '../config/tenantContext';
import { archiveDeletedRecord } from '../utils/auditLogger';

const router = Router();

router.use(authenticate);
router.use(enforceBranchScope);
router.use(requirePagePermission('enquiries', 'VIEW'));

// List enquiries
router.get('/', async (req: Request, res: Response) => {
  try {
    const { status, search, page = 1, limit = 50, branchId } = req.query;
    const targetBranchId = resolveScopedBranchId(req, branchId, 'enquiries');
    const baseQuery: any = {};

    if (req.user?.role === 'COLLECTION_STAFF') {
      const staffId = req.user?.id || req.user?._id;
      baseQuery.staffId = staffId;
    }

    if (status && status !== 'ALL') {
      baseQuery.status = status;
    }

    if (search && String(search).trim()) {
      const sTrim = String(search).trim();
      const term = sTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const amtNum = /^\d+(\.\d+)?$/.test(sTrim) ? Number(sTrim) : null;
      baseQuery.$or = [
        { enquiryNo: { $regex: term, $options: 'i' } },
        { name: { $regex: term, $options: 'i' } },
        { place: { $regex: term, $options: 'i' } },
        { phone: { $regex: term, $options: 'i' } },
        { staffName: { $regex: term, $options: 'i' } },
        { reviewedByName: { $regex: term, $options: 'i' } },
        { remarks: { $regex: term, $options: 'i' } },
        { managerRemarks: { $regex: term, $options: 'i' } },
        ...(amtNum !== null ? [{ amount: amtNum }] : [])
      ];
    }

    const p = Math.max(1, parseInt(String(page)) || 1);
    const l = Math.max(1, parseInt(String(limit)) || 50);
    const skip = (p - 1) * l;
    const isConsolidated = !targetBranchId;

    const perBranch = await mapAcrossUserBranches(req, branchId, 'enquiries', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;
      const [total, list] = await Promise.all([
        Enquiry.countDocuments(query),
        Enquiry.find(query)
          .populate('branchId', 'name code')
          .populate('staffId', 'name username phone')
          .populate('reviewedById', 'name username')
          .sort({ createdAt: -1 })
          .skip(isConsolidated ? 0 : skip)
          .limit(isConsolidated ? skip + l : l)
          .lean()
      ]);
      return { total, enquiries: list.map((e: any) => attachBranchRef(e, branch)) };
    });

    const total = perBranch.reduce((s, r) => s + r.total, 0);
    let enquiries = perBranch.flatMap(r => r.enquiries);
    if (perBranch.length > 1) {
      enquiries.sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
      enquiries = enquiries.slice(skip, skip + l);
    }

    res.json({
      success: true,
      enquiries,
      pagination: {
        page: p,
        limit: l,
        total,
        pages: Math.ceil(total / l)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Create new enquiry (Requires DELETE permission - creating comes under DELETE)
router.post('/', requirePagePermission('enquiries', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { place, membersCount, name, phone, amount, remarks } = req.body;

    if (!String(place || '').trim() || !String(name || '').trim()) {
      res.status(400).json({
        success: false,
        message: 'Place and customer name are required'
      });
      return;
    }
    if (!Number.isFinite(Number(membersCount)) || Number(membersCount) < 1) {
      res.status(400).json({ success: false, message: 'Members count must be at least 1' });
      return;
    }
    if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      res.status(400).json({ success: false, message: 'Requested loan amount must be greater than zero' });
      return;
    }

    const phoneCheck = validatePhone10(phone, { fieldLabel: 'Contact Phone Number' });
    if (!phoneCheck.ok) {
      res.status(400).json({ success: false, message: phoneCheck.message });
      return;
    }

    const reqTarget = getRequestTargetBranchId(req);
    const branchId = (reqTarget && reqTarget !== 'ALL' ? reqTarget : '') || req.user?.branchId;
    if (!branchId || String(branchId) === 'ALL') {
      res.status(400).json({ success: false, message: 'A specific branch is required to create enquiries' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'enquiries', 'EDIT', branchId)) return;

    const staffId = req.user?.id || req.user?._id;
    const staffName = req.user?.name || req.user?.username || 'Field Staff';

    const { Branch } = await import('../models/Branch');
    const branch = await withPrimary(() => Branch.findById(branchId).lean());
    const branchCode = branch?.code || 'PP';

    const counterId = `enquiry_${branchCode}`;
    const existingCounter = await Counter.findById(counterId);
    if (!existingCounter) {
      const [existingCount, existingEnqs] = await Promise.all([
        Enquiry.countDocuments(),
        Enquiry.find({ enquiryNo: new RegExp(`^(?:VIGO|ATH)-${branchCode}-ENQ-`, 'i') }).select('enquiryNo').lean()
      ]);
      let maxSeq = existingCount;
      for (const eq of existingEnqs) {
        const m = String(eq.enquiryNo || '').match(/(\d+)$/);
        if (m) {
          const n = parseInt(m[1], 10);
          if (!isNaN(n) && n > maxSeq) maxSeq = n;
        }
      }
      await Counter.updateOne(
        { _id: counterId },
        { $setOnInsert: { seq: maxSeq } },
        { upsert: true }
      );
    }
    const counter = await Counter.findByIdAndUpdate(
      counterId,
      { $inc: { seq: 1 } },
      { upsert: true, new: true }
    );
    const istDateStr = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(2, 7).replace('-', '');
    const enquiryNo = `VIGO-${branchCode}-ENQ-${istDateStr}-${String(counter.seq).padStart(4, '0')}`;

    const enquiry = await Enquiry.create({
      enquiryNo,
      place: String(place).trim(),
      membersCount: parseInt(String(membersCount)),
      name: String(name).trim(),
      phone: phoneCheck.value,
      amount: parseFloat(String(amount)),
      remarks: remarks ? String(remarks).trim() : '',
      branchId,
      staffId,
      staffName,
      status: 'PENDING'
    });

    res.status(201).json({
      success: true,
      enquiry,
      message: 'Loan enquiry submitted successfully. Manager visit will be scheduled.'
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Manager Review / Record Visit (Requires Manager/Admin role + EDIT permission)
router.put('/:id/review', requirePagePermission('enquiries', 'EDIT'), async (req: Request, res: Response) => {
  try {
    if (!['MAIN_ADMIN', 'BRANCH_ADMIN', 'BRANCH_MANAGER'].includes(req.user?.role || '')) {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Only Branch Manager or Admin can review loan enquiries'
      });
      return;
    }
    const { status, managerRemarks } = req.body;

    if (!status || !['APPROVED', 'REJECTED'].includes(status)) {
      res.status(400).json({
        success: false,
        message: 'Valid status (APPROVED or REJECTED) is required'
      });
      return;
    }

    if (!managerRemarks || !String(managerRemarks).trim()) {
      res.status(400).json({
        success: false,
        message: 'Manager remarks are required when recording a visit decision'
      });
      return;
    }

    const located = await findTenantForId<any>(() => Enquiry.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Enquiry not found' });
      return;
    }
    const enquiry = located.doc;

    if (!assertBranchActionPermission(req, res, 'enquiries', 'EDIT', enquiry.branchId)) return;

    if ((enquiry as any).convertedToLoanId) {
      res.status(400).json({ success: false, message: 'Cannot modify an enquiry that has already been converted to a loan' });
      return;
    }

    const reviewerId = req.user?.id || req.user?._id;
    const reviewerName = req.user?.name || req.user?.username || 'Manager';

    enquiry.status = status;
    enquiry.managerRemarks = String(managerRemarks).trim();
    enquiry.reviewedById = reviewerId as any;
    enquiry.reviewedByName = reviewerName;
    enquiry.reviewedAt = new Date();

    await withTenant(located.tenant, () => enquiry.save());

    res.json({
      success: true,
      enquiry,
      message: `Enquiry successfully marked as ${status} with manager visit remarks.`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/enquiries/:id/member-kyc - Save field verification for an individual member (Requires EDIT permission)
router.post('/:id/member-kyc', requirePagePermission('enquiries', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const {
      memberIndex,
      memberName,
      spouseName,
      nomineeName,
      nomineeRelationship,
      phone,
      guardianRelation,
      location,
      smartCardNumber,
      aadharNumber,
      voterIdNumber,
      panNumber,
      remarks,
      totalGroupMembers
    } = req.body;

    const parsedMemberLoc = parseGeoLocation(location);
    if (parsedMemberLoc === 'INVALID') {
      res.status(400).json({ success: false, message: 'Invalid member location coordinates. Use format "lat, lng" (e.g. 10.6589, 77.0087).' });
      return;
    }

    const located = await findTenantForId<any>(() => Enquiry.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Enquiry not found' });
      return;
    }
    const enquiry = located.doc;

    if (!assertBranchActionPermission(req, res, 'enquiries', 'EDIT', enquiry.branchId)) return;

    if ((enquiry as any).convertedToLoanId) {
      res.status(400).json({ success: false, message: 'Cannot modify an enquiry that has already been converted to a loan' });
      return;
    }

    if (enquiry.status !== 'APPROVED' && enquiry.status !== 'KYC_SUBMITTED') {
      res.status(400).json({
        success: false,
        message: 'KYC details can only be entered after the manager has visited and approved the loan enquiry.'
      });
      return;
    }

    const currentUserId = req.user?.id || req.user?._id;
    const creatorStaffId = (enquiry.staffId as any)?._id || enquiry.staffId;
    if (req.user?.role === 'COLLECTION_STAFF' && String(creatorStaffId) !== String(currentUserId)) {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Only the field staff who logged/created this enquiry can enter KYC details.'
      });
      return;
    }

    // Validate mandatory identification for this member
    if (!memberName || !String(memberName).trim()) {
      res.status(400).json({ success: false, message: 'Member Full Name is required.' });
      return;
    }
    if (!spouseName || !String(spouseName).trim()) {
      res.status(400).json({ success: false, message: 'Spouse / Husband / Father Name is required.' });
      return;
    }
    if (!nomineeName || !String(nomineeName).trim()) {
      res.status(400).json({ success: false, message: 'Nominee Full Name is required.' });
      return;
    }
    const scCheck = validateSmartCard12(smartCardNumber, { required: true });
    if (!scCheck.ok) {
      res.status(400).json({ success: false, message: scCheck.message });
      return;
    }
    const aadharCheck = validateAadhaar12(aadharNumber, { required: true });
    if (!aadharCheck.ok) {
      res.status(400).json({ success: false, message: aadharCheck.message });
      return;
    }
    const voterCheck = validateVoterId(voterIdNumber, { required: true });
    if (!voterCheck.ok) {
      res.status(400).json({ success: false, message: voterCheck.message });
      return;
    }
    const panCheck = validatePan10(panNumber, { required: true });
    if (!panCheck.ok) {
      res.status(400).json({ success: false, message: panCheck.message });
      return;
    }

    const memberPhoneCheck = validatePhone10(phone, { fieldLabel: 'Member Contact Phone' });
    if (!memberPhoneCheck.ok) {
      res.status(400).json({ success: false, message: memberPhoneCheck.message });
      return;
    }

    const idx = Number(memberIndex) || 1;
    const memberData: IEnquiryMemberKYC = {
      memberIndex: idx,
      memberName: String(memberName).trim(),
      guardianRelation: normalizeGuardianRelation(guardianRelation),
      spouseName: String(spouseName).trim(),
      nomineeName: String(nomineeName).trim(),
      nomineeRelationship: nomineeRelationship ? String(nomineeRelationship).trim() : 'Spouse',
      phone: memberPhoneCheck.value,
      ...(parsedMemberLoc ? { location: { lat: parsedMemberLoc.lat, lng: parsedMemberLoc.lng, updatedAt: new Date() } } : {}),
      smartCardNumber: scCheck.value,
      aadharNumber: aadharCheck.value,
      voterIdNumber: String(voterIdNumber).trim().toUpperCase(),
      panNumber: panCheck.value
    };

    if (!enquiry.kyc) {
      enquiry.kyc = {
        members: [],
        smartCardNumber: '',
        aadharNumber: '',
        voterIdNumber: '',
        panNumber: '',
        remarks: '',
        submittedAt: new Date(),
        submittedById: currentUserId as any,
        submittedByName: req.user?.name || req.user?.username || 'Field Staff'
      };
    }

    let existingMembers = enquiry.kyc.members ? [...enquiry.kyc.members] : [];
    const existingIndex = existingMembers.findIndex(m => m.memberIndex === idx);
    if (existingIndex >= 0) {
      existingMembers[existingIndex] = memberData;
    } else {
      existingMembers.push(memberData);
    }

    existingMembers.sort((a, b) => a.memberIndex - b.memberIndex);
    enquiry.kyc.members = existingMembers;

    // If totalGroupMembers was provided, keep enquiry.membersCount synchronized
    if (totalGroupMembers && Number(totalGroupMembers) > 0) {
      const newTotal = Number(totalGroupMembers);
      enquiry.membersCount = newTotal;
      if (existingMembers.length > newTotal) {
        existingMembers = existingMembers.slice(0, newTotal);
        enquiry.kyc.members = existingMembers;
      }
    }

    if (idx === 1 || !enquiry.kyc.smartCardNumber) {
      enquiry.kyc.smartCardNumber = memberData.smartCardNumber;
      enquiry.kyc.aadharNumber = memberData.aadharNumber;
      enquiry.kyc.voterIdNumber = memberData.voterIdNumber;
      enquiry.kyc.panNumber = memberData.panNumber;
    }
    if (remarks) {
      enquiry.kyc.remarks = String(remarks).trim();
    }
    enquiry.kyc.submittedAt = new Date();
    enquiry.kyc.submittedById = currentUserId as any;
    enquiry.kyc.submittedByName = req.user?.name || req.user?.username || 'Field Staff';

    // Verification check: require all 7 mandatory KYC/nominee fields to match client checklist
    const targetCount = enquiry.membersCount || 1;
    const verifiedMembers = existingMembers.filter(m =>
      m.memberName && m.spouseName && m.nomineeName && m.smartCardNumber && m.aadharNumber && m.voterIdNumber && m.panNumber
    );

    const isAllCompleted = verifiedMembers.length >= targetCount;

    if (isAllCompleted) {
      enquiry.status = 'KYC_SUBMITTED';
    } else {
      // Remain in APPROVED status until all members are verified
      enquiry.status = 'APPROVED';
    }

    await withTenant(located.tenant, () => enquiry.save());

    res.json({
      success: true,
      enquiry,
      savedMemberIndex: idx,
      verifiedCount: verifiedMembers.length,
      targetCount,
      isAllCompleted,
      message: isAllCompleted
        ? `All ${targetCount} group members successfully verified! Group KYC completed.`
        : `Member #${idx} (${memberData.memberName}) verified & saved. (${verifiedMembers.length} of ${targetCount} members completed)`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// DELETE /api/enquiries/:id/member/:memberIndex - Remove a member from the group KYC (Requires DELETE permission)
router.delete('/:id/member/:memberIndex', requirePagePermission('enquiries', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Enquiry.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Enquiry not found' });
      return;
    }
    const enquiry = located.doc;

    if (!assertBranchActionPermission(req, res, 'enquiries', 'DELETE', enquiry.branchId)) return;

    if ((enquiry as any).convertedToLoanId) {
      res.status(400).json({ success: false, message: 'Cannot modify an enquiry that has already been converted to a loan' });
      return;
    }

    const currentUserId = req.user?.id || req.user?._id;
    const creatorStaffId = (enquiry.staffId as any)?._id || enquiry.staffId;
    if (req.user?.role === 'COLLECTION_STAFF' && String(creatorStaffId) !== String(currentUserId)) {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Only the field staff who logged/created this enquiry can modify members.'
      });
      return;
    }

    const memberIdx = Number(req.params.memberIndex);
    let remainingMembers: any[] = [];
    let memberExisted = false;
    let removedMemberSnap: any = null;
    if (enquiry.kyc && Array.isArray(enquiry.kyc.members)) {
      const plainMembers = enquiry.kyc.members.map((m: any) => (m.toObject ? m.toObject() : m));
      removedMemberSnap = plainMembers.find((m: any) => m.memberIndex === memberIdx) || null;
      memberExisted = Boolean(removedMemberSnap);
      remainingMembers = plainMembers
        .filter((m: any) => m.memberIndex !== memberIdx)
        .map((m: any) => ({
          ...m,
          memberIndex: m.memberIndex > memberIdx ? m.memberIndex - 1 : m.memberIndex
        }))
        .sort((a: any, b: any) => a.memberIndex - b.memberIndex);
      enquiry.kyc.members = remainingMembers;
    }

    if (memberExisted) {
      enquiry.membersCount = Math.max(1, (enquiry.membersCount || 1) - 1);
    }
    if (remainingMembers.length > 0) {
      enquiry.kyc!.smartCardNumber = remainingMembers[0].smartCardNumber || '';
      enquiry.kyc!.aadharNumber = remainingMembers[0].aadharNumber || '';
      enquiry.kyc!.voterIdNumber = remainingMembers[0].voterIdNumber || '';
      enquiry.kyc!.panNumber = remainingMembers[0].panNumber || '';
    }

    // Check if all remaining members have all 7 mandatory fields verified
    const verifiedMembers = remainingMembers.filter((m: any) =>
      m.memberName && m.spouseName && m.nomineeName && m.smartCardNumber && m.aadharNumber && m.voterIdNumber && m.panNumber
    );
    const isAllCompleted = verifiedMembers.length >= enquiry.membersCount && remainingMembers.length > 0;

    if (isAllCompleted) {
      enquiry.status = 'KYC_SUBMITTED';
    } else {
      enquiry.status = 'APPROVED';
    }

    await withTenant(located.tenant, () => enquiry.save());

    if (memberExisted && removedMemberSnap) {
      await archiveDeletedRecord({
        tenant: located.tenant,
        branchId: enquiry.branchId,
        sourcePage: 'Loan Enquiries',
        entityType: 'ENQUIRY_MEMBER',
        originalId: `${enquiry._id}#${memberIdx}`,
        recordLabel: removedMemberSnap.memberName || `Enquiry ${enquiry.enquiryNo || ''} Member #${memberIdx}`,
        req,
        summaryLines: [
          `Enquiry: ${enquiry.enquiryNo || enquiry.groupName || enquiry._id}`,
          removedMemberSnap.aadharNumber ? `Aadhaar: ${removedMemberSnap.aadharNumber}` : ''
        ],
        snapshot: removedMemberSnap
      });
    }

    res.json({
      success: true,
      enquiry,
      remainingCount: enquiry.membersCount,
      verifiedCount: verifiedMembers.length,
      isAllCompleted,
      message: isAllCompleted
        ? `Member removed. All remaining ${enquiry.membersCount} member(s) are verified! Group KYC completed.`
        : `Member removed. Group now has ${enquiry.membersCount} member(s) (${verifiedMembers.length} verified).`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// POST /api/enquiries/:id/kyc - Collection Staff / Creator submits customer KYC (Requires EDIT permission)
router.post('/:id/kyc', requirePagePermission('enquiries', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { members, smartCardNumber, aadharNumber, voterIdNumber, panNumber, remarks } = req.body;

    const located = await findTenantForId<any>(() => Enquiry.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Enquiry not found' });
      return;
    }
    const enquiry = located.doc;

    if (!assertBranchActionPermission(req, res, 'enquiries', 'EDIT', enquiry.branchId)) return;

    if ((enquiry as any).convertedToLoanId) {
      res.status(400).json({ success: false, message: 'Cannot modify an enquiry that has already been converted to a loan' });
      return;
    }

    // Ensure manager has visited and approved before KYC details can be entered
    if (enquiry.status !== 'APPROVED' && enquiry.status !== 'KYC_SUBMITTED') {
      res.status(400).json({
        success: false,
        message: 'KYC details can only be entered after the manager has visited and approved the loan enquiry.'
      });
      return;
    }

    const currentUserId = req.user?.id || req.user?._id;
    // Check if collection staff is the one who logged/created this enquiry or manager/admin
    const creatorStaffId = (enquiry.staffId as any)?._id || enquiry.staffId;
    if (req.user?.role === 'COLLECTION_STAFF' && String(creatorStaffId) !== String(currentUserId)) {
      res.status(403).json({
        success: false,
        message: 'Forbidden: Only the field staff who logged/created this enquiry can enter KYC details.'
      });
      return;
    }

    let parsedMembers: any[] = [];
    if (Array.isArray(members) && members.length > 0) {
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        if (!m.memberName || !m.smartCardNumber || !m.aadharNumber || !m.voterIdNumber || !m.panNumber) {
          res.status(400).json({
            success: false,
            message: `Member #${i + 1} (${m.memberName || 'Unnamed'}): Member Name, Smart Card, Aadhaar, Voter ID, and PAN are mandatory.`
          });
          return;
        }
        const mScCheck = validateSmartCard12(m.smartCardNumber, { required: true, fieldLabel: `Member #${i + 1} Smart Card Number` });
        if (!mScCheck.ok) {
          res.status(400).json({ success: false, message: mScCheck.message });
          return;
        }
        const mAadharCheck = validateAadhaar12(m.aadharNumber, { required: true, fieldLabel: `Member #${i + 1} Aadhaar Number` });
        if (!mAadharCheck.ok) {
          res.status(400).json({ success: false, message: mAadharCheck.message });
          return;
        }
        const mVoterCheck = validateVoterId(m.voterIdNumber, { required: true, fieldLabel: `Member #${i + 1} Voter ID Number` });
        if (!mVoterCheck.ok) {
          res.status(400).json({ success: false, message: mVoterCheck.message });
          return;
        }
        const mPanCheck = validatePan10(m.panNumber, { required: true, fieldLabel: `Member #${i + 1} PAN Card Number` });
        if (!mPanCheck.ok) {
          res.status(400).json({ success: false, message: mPanCheck.message });
          return;
        }

        const mPhoneCheck = validatePhone10(m.phone, { fieldLabel: `Member #${i + 1} Phone Number` });
        if (!mPhoneCheck.ok) {
          res.status(400).json({ success: false, message: mPhoneCheck.message });
          return;
        }

        const mLoc = parseGeoLocation(m.location);
        if (mLoc === 'INVALID') {
          res.status(400).json({
            success: false,
            message: `Member #${i + 1} (${m.memberName || 'Unnamed'}): Invalid location coordinates.`
          });
          return;
        }

        parsedMembers.push({
          memberIndex: m.memberIndex || (i + 1),
          memberName: String(m.memberName).trim(),
          guardianRelation: normalizeGuardianRelation(m.guardianRelation),
          spouseName: m.spouseName ? String(m.spouseName).trim() : '',
          nomineeName: m.nomineeName ? String(m.nomineeName).trim() : '',
          nomineeRelationship: m.nomineeRelationship ? String(m.nomineeRelationship).trim() : 'Spouse',
          phone: mPhoneCheck.value,
          ...(mLoc ? { location: { lat: mLoc.lat, lng: mLoc.lng, updatedAt: new Date() } } : {}),
          smartCardNumber: mScCheck.value,
          aadharNumber: mAadharCheck.value,
          voterIdNumber: String(m.voterIdNumber).trim().toUpperCase(),
          panNumber: mPanCheck.value
        });
      }
    } else {
      // Fallback for single-member payload
      if (!smartCardNumber || !aadharNumber || !voterIdNumber || !panNumber) {
        res.status(400).json({
          success: false,
          message: 'All 4 KYC identification details are mandatory: Smart Card No, Aadhaar No, Voter ID No, and PAN No.'
        });
        return;
      }
      const fSc = validateSmartCard12(smartCardNumber, { required: true });
      if (!fSc.ok) { res.status(400).json({ success: false, message: fSc.message }); return; }
      const fAa = validateAadhaar12(aadharNumber, { required: true });
      if (!fAa.ok) { res.status(400).json({ success: false, message: fAa.message }); return; }
      const fPn = validatePan10(panNumber, { required: true });
      if (!fPn.ok) { res.status(400).json({ success: false, message: fPn.message }); return; }
      parsedMembers.push({
        memberIndex: 1,
        memberName: enquiry.name,
        spouseName: '',
        nomineeName: '',
        nomineeRelationship: 'Spouse',
        phone: enquiry.phone || '',
        smartCardNumber: fSc.value,
        aadharNumber: fAa.value,
        voterIdNumber: String(voterIdNumber).trim().toUpperCase(),
        panNumber: fPn.value
      });
    }

    const primaryMember = parsedMembers[0] || {};

    enquiry.kyc = {
      members: parsedMembers,
      smartCardNumber: primaryMember.smartCardNumber || '',
      aadharNumber: primaryMember.aadharNumber || '',
      voterIdNumber: primaryMember.voterIdNumber || '',
      panNumber: primaryMember.panNumber || '',
      remarks: remarks ? String(remarks).trim() : '',
      submittedAt: new Date(),
      submittedById: currentUserId as any,
      submittedByName: req.user?.name || req.user?.username || 'Field Staff'
    };

    // If members were deleted/reduced, sync enquiry.membersCount with remaining active members
    if (Array.isArray(members) && parsedMembers.length > 0) {
      enquiry.membersCount = parsedMembers.length;
    }

    const targetCount = enquiry.membersCount || 1;
    const isAllCompleted = !Array.isArray(members) || (parsedMembers.length >= targetCount);

    if (isAllCompleted) {
      enquiry.status = 'KYC_SUBMITTED';
    } else {
      enquiry.status = 'APPROVED';
    }

    await withTenant(located.tenant, () => enquiry.save());

    res.json({
      success: true,
      enquiry,
      verifiedCount: parsedMembers.length,
      targetCount,
      isAllCompleted,
      message: isAllCompleted
        ? `KYC verification for all ${parsedMembers.length} member(s) submitted successfully.`
        : `KYC for ${parsedMembers.length} member(s) saved (${parsedMembers.length} of ${targetCount} completed).`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete enquiry (Requires DELETE permission)
router.delete('/:id', requirePagePermission('enquiries', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Enquiry.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Enquiry not found' });
      return;
    }
    const enquiry = located.doc;
    if (!assertBranchActionPermission(req, res, 'enquiries', 'DELETE', enquiry.branchId)) return;

    if ((enquiry as any).convertedToLoanId) {
      res.status(400).json({ success: false, message: 'Cannot modify an enquiry that has already been converted to a loan' });
      return;
    }
    await withTenant(located.tenant, () => Enquiry.findByIdAndDelete(req.params.id));
    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: enquiry.branchId,
      sourcePage: 'Loan Enquiries',
      entityType: 'ENQUIRY',
      originalId: enquiry._id,
      recordLabel: enquiry.enquiryNo || enquiry.groupName || enquiry.customerName || 'Enquiry',
      req,
      amount: Number(enquiry.requestedAmount || enquiry.loanAmount || 0),
      summaryLines: [
        enquiry.groupName ? `Group: ${enquiry.groupName}` : '',
        enquiry.customerName ? `Applicant: ${enquiry.customerName}` : '',
        enquiry.status ? `Status: ${enquiry.status}` : ''
      ],
      snapshot: enquiry
    });
    res.json({ success: true, message: 'Enquiry deleted' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
