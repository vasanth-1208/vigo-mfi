import mongoose from 'mongoose';
import { User } from '../models/User';
import { Customer } from '../models/Customer';
import { validatePhone10 } from './phoneValidation';
import { withPrimary } from '../config/tenantContext';

export async function resolveStaffByNameInBranch(branchId: any, staffName: string) {
  const trimmed = String(staffName || '').trim();
  if (!trimmed) return null;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameRegex = { $regex: `^${escaped}$`, $options: 'i' };

  if (branchId) {
    const branchStaff = await withPrimary(() =>
      User.findOne({ branchId, name: nameRegex }).select('_id name branchId').lean()
    );
    if (branchStaff) return branchStaff;
  }

  return withPrimary(() =>
    User.findOne({ branchId: null, name: nameRegex }).select('_id name branchId').lean()
  );
}

export async function resolveStaffAssignment(opts: {
  branchId: any;
  staffId: any;
  staffName: any;
}): Promise<
  | { ok: true; hasChange: boolean; staffId: any; staffName: string }
  | { ok: false; errorStatus: number; errorMessage: string }
> {
  const { branchId, staffId, staffName } = opts;

  if (staffId !== undefined) {
    const rawId = staffId ? String(staffId).trim() : '';
    if (!rawId || rawId === 'MANAGER') {
      return {
        ok: true,
        hasChange: true,
        staffId: null,
        staffName: staffName !== undefined ? String(staffName || '').trim() : ''
      };
    }
    if (!mongoose.Types.ObjectId.isValid(rawId)) {
      return { ok: false, errorStatus: 400, errorMessage: 'Invalid collection staff user ID' };
    }
    const staffUser = await withPrimary(() => User.findById(rawId).select('_id name branchId').lean());
    if (!staffUser) {
      return { ok: false, errorStatus: 404, errorMessage: 'Assigned collection staff member not found' };
    }
    if (branchId && staffUser.branchId && String(staffUser.branchId) !== String(branchId)) {
      return { ok: false, errorStatus: 400, errorMessage: 'Assigned staff member belongs to a different branch' };
    }
    return {
      ok: true,
      hasChange: true,
      staffId: staffUser._id,
      staffName: String(staffUser.name || staffName || '').trim()
    };
  }

  if (staffName !== undefined) {
    const trimmed = String(staffName || '').trim();
    if (!trimmed) {
      return { ok: true, hasChange: true, staffId: null, staffName: '' };
    }
    const matched = await resolveStaffByNameInBranch(branchId, trimmed);
    return {
      ok: true,
      hasChange: true,
      staffId: matched?._id || null,
      staffName: matched?.name || trimmed
    };
  }

  return { ok: true, hasChange: false, staffId: undefined, staffName: '' };
}

export async function resolveGroupHeadFields(opts: {
  branchId: any;
  headCustomerId: any;
  headName: any;
  headPhone: any;
  currentGroup?: any;
}): Promise<
  | { ok: true; applyFields: Record<string, any> }
  | { ok: false; errorStatus: number; errorMessage: string }
> {
  const { branchId, headCustomerId, headName, headPhone, currentGroup } = opts;
  if (headCustomerId !== undefined) {
    const rawCid = headCustomerId ? String(headCustomerId).trim() : '';
    if (!rawCid) {
      return { ok: true, applyFields: { headCustomerId: null, headName: '', headPhone: '' } };
    }
    if (!mongoose.Types.ObjectId.isValid(rawCid)) {
      return { ok: false, errorStatus: 400, errorMessage: 'Invalid Group Head customer ID' };
    }
    const cust = await Customer.findOne({ _id: rawCid, branchId }).select('_id name phone').lean();
    if (!cust) {
      return { ok: false, errorStatus: 400, errorMessage: 'Selected Group Head customer was not found in this branch' };
    }
    return {
      ok: true,
      applyFields: {
        headCustomerId: cust._id,
        headName: String(cust.name || '').trim(),
        headPhone: String(cust.phone || '').trim()
      }
    };
  }

  const applyFields: Record<string, any> = {};
  if (headName !== undefined) {
    if (currentGroup && headName !== currentGroup.headName) {
      applyFields.headCustomerId = null;
    }
    applyFields.headName = String(headName || '').trim();
  }
  if (headPhone !== undefined) {
    const headPhoneCheck = validatePhone10(headPhone, {
      fieldLabel: 'Group Head Phone',
      existingValue: currentGroup?.headPhone
    });
    if (!headPhoneCheck.ok) {
      return { ok: false, errorStatus: 400, errorMessage: headPhoneCheck.message };
    }
    applyFields.headPhone = headPhoneCheck.value;
  }
  return { ok: true, applyFields };
}
