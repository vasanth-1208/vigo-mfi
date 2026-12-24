import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { User } from '../models/User';
import { Group } from '../models/Group';
import { Loan } from '../models/Loan';
import { Expense } from '../models/Expense';
import { FollowUp } from '../models/FollowUp';
import { authenticate, invalidateUserAuthCache, resolveUserPresence } from '../middleware/auth';
import {
  assertBranchActionPermission,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { getSecondaryConnection, withTenant } from '../config/tenantContext';
import { validatePhone10 } from '../utils/phoneValidation';
import {
  ALL_PAGE_KEYS,
  extractBranchIdString,
  hasMinPermission,
  normalizePermissionLevel,
  sanitizeBranchPermissions,
  syncAllowedPagesFromBranchPermissions
} from '../utils/permissions';
import { resolveScopedBranchId } from '../utils/branchScope';
import { archiveDeletedRecord } from '../utils/auditLogger';

const router = Router();

router.use(authenticate);

router.param('id', (_req: Request, res: Response, next, idVal) => {
  if (!mongoose.Types.ObjectId.isValid(String(idVal))) {
    res.status(400).json({ success: false, message: 'Invalid user ID format' });
    return;
  }
  next();
});

router.get('/', async (req: Request, res: Response) => {
  try {
    const query: any = {};
    const scopedBranch = resolveScopedBranchId(req, req.query.branchId);
    if (scopedBranch) {
      query.branchId = scopedBranch;
    }

    if (req.query.role) {
      query.role = req.query.role;
    }

    if (req.query.includeInactive === 'true') {
      if (req.query.active !== undefined) {
        query.active = req.query.active === 'true';
      }
    } else {
      // By default: ONLY active staff are returned anywhere across any tab or dropdown
      query.active = true;
    }

    const users = await withTenant('PP', () =>
      User.find(query).select('-passwordHash').populate('branchId').sort({ name: 1 }).lean()
    );
    const enrichedUsers = users.map((u: any) => ({
      ...u,
      ...resolveUserPresence(u)
    }));
    res.json({ success: true, users: enrichedUsers });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/', requirePagePermission('staff', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { username, password, name, role, branchId, phone, branchPermissions, collectionsViewMode } = req.body;
    const cleanUsername = String(username || '').trim().toLowerCase();
    const cleanName = String(name || '').trim();
    const cleanPassword = String(password || '');
    if (!cleanUsername || !cleanPassword.trim() || !cleanName || !role) {
      res.status(400).json({ success: false, message: 'Missing required user fields' });
      return;
    }
    if (cleanPassword.trim().length < 6) {
      res.status(400).json({ success: false, message: 'Password must be at least 6 characters.' });
      return;
    }
    const phoneCheck = validatePhone10(phone, { fieldLabel: 'Staff Phone Number' });
    if (!phoneCheck.ok) {
      res.status(400).json({ success: false, message: phoneCheck.message });
      return;
    }

    if (req.user?.role !== 'MAIN_ADMIN') {
      if (role === 'MAIN_ADMIN' || role === 'BRANCH_ADMIN') {
        res.status(403).json({ success: false, message: 'Forbidden: Cannot create administrator accounts' });
        return;
      }
    }

    const existing = await withTenant('PP', () => User.findOne({ username: cleanUsername }));
    if (existing) {
      res.status(400).json({ success: false, message: 'Username already in use' });
      return;
    }

    const cleanBranchId =
      branchId && String(branchId).trim() && String(branchId) !== 'null' && String(branchId) !== 'undefined'
        ? String(branchId).trim()
        : '';

    const reqHeaderBranch = getRequestTargetBranchId(req);
    const effectiveBranchId =
      req.user?.role === 'MAIN_ADMIN'
        ? (role === 'MAIN_ADMIN' ? null : (cleanBranchId || null))
        : (cleanBranchId || (reqHeaderBranch !== 'ALL' ? reqHeaderBranch : '') || req.user?.branchId || null);

    if (role !== 'MAIN_ADMIN' && !effectiveBranchId) {
      res.status(400).json({ success: false, message: 'Branch assignment is required for non-Main Admin accounts' });
      return;
    }

    if (effectiveBranchId && !assertBranchActionPermission(req, res, 'staff', 'EDIT', effectiveBranchId)) {
      return;
    }

    let sanitizedBp: Record<string, any> | undefined;
    let syncedAllowedPages: string[] | undefined;
    if (branchPermissions && typeof branchPermissions === 'object' && !Array.isArray(branchPermissions)) {
      sanitizedBp = sanitizeBranchPermissions(
        branchPermissions,
        req.user!.role,
        role,
        effectiveBranchId ? String(effectiveBranchId) : null
      );
      syncedAllowedPages = syncAllowedPagesFromBranchPermissions(
        sanitizedBp,
        effectiveBranchId ? String(effectiveBranchId) : null
      );
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const resolvedViewMode = collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN';

    const user = await withTenant('PP', () =>
      User.create({
        username: cleanUsername,
        passwordHash,
        name: String(name).trim(),
        role,
        branchId: effectiveBranchId,
        phone: phoneCheck.value,
        collectionsViewMode: resolvedViewMode,
        ...(sanitizedBp ? { branchPermissions: sanitizedBp, allowedPages: syncedAllowedPages } : {})
      })
    );

    res.status(201).json({
      success: true,
      user: {
        id: user._id,
        username: user.username,
        name: user.name,
        role: user.role,
        branchId: user.branchId,
        phone: user.phone,
        allowedPages: user.allowedPages || [],
        branchPermissions: user.branchPermissions || {},
        collectionsViewMode: user.collectionsViewMode || 'MODERN'
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Update permissions for all users with a specific role (supports per-branch matrix & legacy allowedPages)
router.put('/role-permissions', requirePagePermission('staff', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { role, allowedPages, branchPermissions, targetPermissionBranchId, branchId, collectionsViewMode } = req.body;
    const validViewMode = collectionsViewMode === 'CLASSIC' || collectionsViewMode === 'MODERN' ? collectionsViewMode : undefined;
    if (!role || (!Array.isArray(allowedPages) && (!branchPermissions || typeof branchPermissions !== 'object') && !validViewMode)) {
      res.status(400).json({ success: false, message: 'Role and permissions payload are required' });
      return;
    }

    if (req.user?.role !== 'MAIN_ADMIN') {
      if (role === 'MAIN_ADMIN' || role === 'BRANCH_ADMIN') {
        res.status(403).json({ success: false, message: 'Forbidden: Cannot edit administrator permissions' });
        return;
      }
    }

    const scopeBranch = branchId || (getRequestTargetBranchId(req) !== 'ALL' ? getRequestTargetBranchId(req) : '');
    const filter: any = { role };
    if (req.user?.role !== 'MAIN_ADMIN') {
      const resolvedScope = resolveScopedBranchId(req, scopeBranch, 'staff');
      if (resolvedScope) filter.branchId = resolvedScope;
    } else if (scopeBranch && scopeBranch !== 'ALL') {
      filter.branchId = scopeBranch;
    }

    const matchingUsers = await withTenant('PP', () => User.find(filter));
    let modifiedCount = 0;

    if (branchPermissions && typeof branchPermissions === 'object') {
      const scopeOwnBranchId = branchId && String(branchId) !== 'ALL' ? String(branchId) : '';
      const cleanIncoming = sanitizeBranchPermissions(branchPermissions, req.user!.role, role, scopeOwnBranchId || null);
      const specificTabBranch = targetPermissionBranchId ? String(targetPermissionBranchId).trim() : '';

      await withTenant('PP', async () => {
        for (const u of matchingUsers) {
          if (req.user?.role !== 'MAIN_ADMIN') {
            if (u.branchId && !hasMinPermission(
              normalizePermissionLevel((req.user?.branchPermissions?.[extractBranchIdString(u.branchId)]?.staff) || 'NONE'),
              'EDIT'
            ) && String(u.branchId) !== String(req.user?.branchId)) {
              continue;
            }
          }

          const perUserSanitized = sanitizeBranchPermissions(
            branchPermissions,
            req.user!.role,
            u.role,
            extractBranchIdString(u.branchId)
          );
          const existingMap = u.branchPermissions && typeof u.branchPermissions === 'object'
            ? { ...u.branchPermissions }
            : {};

          if (specificTabBranch && perUserSanitized[specificTabBranch]) {
            existingMap[specificTabBranch] = perUserSanitized[specificTabBranch];
          } else {
            for (const [bid, pageMap] of Object.entries(perUserSanitized)) {
              existingMap[bid] = pageMap;
            }
          }

          u.branchPermissions = existingMap;
          u.allowedPages = syncAllowedPagesFromBranchPermissions(existingMap, extractBranchIdString(u.branchId), u.allowedPages);
          if (validViewMode) {
            u.collectionsViewMode = validViewMode;
          }
          u.markModified('branchPermissions');
          await u.save();
          modifiedCount++;
        }
      });
    } else if (Array.isArray(allowedPages)) {
      const filteredPages = req.user?.role === 'MAIN_ADMIN'
        ? allowedPages
        : allowedPages.filter((p: string) => p !== 'branches' && p !== 'import');
      const sanitizedPages = filteredPages.length === 0 ? ['__NONE__'] : filteredPages;

      await withTenant('PP', async () => {
        for (const u of matchingUsers) {
          if (req.user?.role !== 'MAIN_ADMIN') {
            if (u.branchId && !hasMinPermission(
              normalizePermissionLevel((req.user?.branchPermissions?.[extractBranchIdString(u.branchId)]?.staff) || 'NONE'),
              'EDIT'
            ) && String(u.branchId) !== String(req.user?.branchId)) {
              continue;
            }
          }
          u.allowedPages = sanitizedPages;
          if (validViewMode) {
            u.collectionsViewMode = validViewMode;
          }
          await u.save();
          modifiedCount++;
        }
      });
    } else if (validViewMode) {
      await withTenant('PP', async () => {
        for (const u of matchingUsers) {
          if (req.user?.role !== 'MAIN_ADMIN') {
            if (u.branchId && !hasMinPermission(
              normalizePermissionLevel((req.user?.branchPermissions?.[extractBranchIdString(u.branchId)]?.staff) || 'NONE'),
              'EDIT'
            ) && String(u.branchId) !== String(req.user?.branchId)) {
              continue;
            }
          }
          u.collectionsViewMode = validViewMode;
          await u.save();
          modifiedCount++;
        }
      });
    }

    invalidateUserAuthCache();
    res.json({
      success: true,
      modifiedCount,
      message: `Permissions updated for ${modifiedCount} user(s) with role ${role}`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.put('/:id', requirePagePermission('staff', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const existing = await withTenant('PP', () => User.findById(req.params.id));
    if (!existing) {
      res.status(404).json({ success: false, message: 'User not found' });
      return;
    }

    const isSelf = String(existing._id) === String(req.user?.id || req.user?._id);

    if (existing.branchId && !assertBranchActionPermission(req, res, 'staff', 'EDIT', existing.branchId)) {
      return;
    }

    if (req.user?.role !== 'MAIN_ADMIN') {
      if (existing.role === 'MAIN_ADMIN') {
        res.status(403).json({ success: false, message: 'Forbidden: Cannot edit Main Administrator' });
        return;
      }
      if (existing.role === 'BRANCH_ADMIN' && !isSelf) {
        res.status(403).json({ success: false, message: 'Forbidden: Cannot edit other Branch Administrator accounts' });
        return;
      }
    }

    const { username, name, role, branchId, phone, active, password, allowedPages, branchPermissions, collectionsViewMode } = req.body;
    const updates: any = {};

    if (username !== undefined) {
      const cleanUsername = String(username || '').trim().toLowerCase();
      if (!cleanUsername || /\s/.test(cleanUsername)) {
        res.status(400).json({ success: false, message: 'Valid username without spaces is required' });
        return;
      }
      if (cleanUsername !== existing.username) {
        const duplicate = await withTenant('PP', () =>
          User.exists({ username: cleanUsername, _id: { $ne: existing._id } })
        );
        if (duplicate) {
          res.status(400).json({ success: false, message: 'Username already in use' });
          return;
        }
        updates.username = cleanUsername;
      }
    }

    if (name !== undefined) {
      const cleanName = String(name || '').trim();
      if (!cleanName) {
        res.status(400).json({ success: false, message: 'Staff full name cannot be empty' });
        return;
      }
      updates.name = cleanName;
    }
    const effectiveRole = role && req.user?.role === 'MAIN_ADMIN' ? role : existing.role;
    if (role && req.user?.role === 'MAIN_ADMIN') {
      updates.role = role;
      if (role !== existing.role && !Array.isArray(allowedPages) && !branchPermissions) {
        updates.allowedPages = [];
        updates.branchPermissions = {};
      }
    }

    const oldBranchId = existing.branchId ? String(existing.branchId) : null;
    let effectiveBranchId = oldBranchId;
    if (branchId !== undefined && req.user?.role === 'MAIN_ADMIN') {
      const cleanBranchId =
        branchId && String(branchId).trim() && String(branchId) !== 'null' && String(branchId) !== 'undefined'
          ? String(branchId).trim()
          : null;
      if (effectiveRole !== 'MAIN_ADMIN' && !cleanBranchId) {
        res.status(400).json({ success: false, message: 'Branch assignment is required for non-Main Admin accounts' });
        return;
      }
      effectiveBranchId = effectiveRole === 'MAIN_ADMIN' ? null : cleanBranchId;
      updates.branchId = effectiveBranchId;
      if (effectiveBranchId !== oldBranchId && !branchPermissions && !Array.isArray(allowedPages)) {
        updates.branchPermissions = {};
        updates.allowedPages = [];
      }
    }

    if (phone !== undefined) {
      const phoneCheck = validatePhone10(phone, { fieldLabel: 'Staff Phone Number', existingValue: existing.phone });
      if (!phoneCheck.ok) {
        res.status(400).json({ success: false, message: phoneCheck.message });
        return;
      }
      updates.phone = phoneCheck.value;
    }
    if (active !== undefined && !isSelf) updates.active = active;
    if (collectionsViewMode === 'CLASSIC' || collectionsViewMode === 'MODERN') {
      updates.collectionsViewMode = collectionsViewMode;
    }

    if (branchPermissions && typeof branchPermissions === 'object' && !Array.isArray(branchPermissions)) {
      if (req.user?.role === 'MAIN_ADMIN' || !isSelf) {
        const sanitizedBp = sanitizeBranchPermissions(
          branchPermissions,
          req.user!.role,
          effectiveRole,
          effectiveBranchId
        );
        // Ensure MAIN_ADMIN keeps staff & branches DELETE
        if (effectiveRole === 'MAIN_ADMIN') {
          for (const key of Object.keys(sanitizedBp)) {
            sanitizedBp[key].staff = 'DELETE';
            sanitizedBp[key].branches = 'DELETE';
          }
        }
        updates.branchPermissions = sanitizedBp;
        updates.allowedPages = syncAllowedPagesFromBranchPermissions(
          sanitizedBp,
          effectiveBranchId,
          existing.allowedPages
        );
      }
    } else if (Array.isArray(allowedPages)) {
      if (req.user?.role === 'MAIN_ADMIN') {
        updates.allowedPages = allowedPages.length === 0 ? ['__NONE__'] : allowedPages;
      } else if (!isSelf) {
        const filtered = allowedPages.filter((p: string) => p !== 'branches' && p !== 'import');
        updates.allowedPages = filtered.length === 0 ? ['__NONE__'] : filtered;
      }
    }

    if (password !== undefined && String(password).length > 0) {
      const trimmedPwd = String(password).trim();
      if (trimmedPwd.length < 6) {
        res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
        return;
      }
      const salt = await bcrypt.genSalt(10);
      updates.passwordHash = await bcrypt.hash(trimmedPwd, salt);
    }

    const user = await withTenant('PP', () =>
      User.findByIdAndUpdate(req.params.id, updates, { new: true }).select('-passwordHash').populate('branchId')
    );
    invalidateUserAuthCache(String(req.params.id));

    // Propagate staff display name renames to denormalized Group, Loan, Expense & FollowUp records
    if (updates.name && updates.name !== existing.name) {
      const oldName = String(existing.name || '').trim();
      const staffFilter = oldName
        ? { $or: [{ staffId: existing._id }, { staffName: oldName }] }
        : { staffId: existing._id };
      const loanFilter = oldName
        ? { $or: [{ assignedStaffId: existing._id }, { assignedStaffName: oldName }] }
        : { assignedStaffId: existing._id };

      const syncStaffName = async () => {
        await Promise.all([
          Group.updateMany(staffFilter, { $set: { staffName: updates.name } }),
          Loan.updateMany(loanFilter, { $set: { assignedStaffName: updates.name } }),
          Expense.updateMany(staffFilter, { $set: { staffName: updates.name } }),
          FollowUp.updateMany(staffFilter, { $set: { staffName: updates.name } })
        ]);
      };

      await withTenant('PP', syncStaffName);
      if (getSecondaryConnection()) {
        await withTenant('SECONDARY', syncStaffName);
      }
    }

    res.json({ success: true, user, message: 'Staff profile updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete user (Requires DELETE permission on 'staff')
router.delete('/:id', requirePagePermission('staff', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const user = await withTenant('PP', () => User.findById(req.params.id));
    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' });
      return;
    }

    if (user.role === 'MAIN_ADMIN') {
      res.status(400).json({ success: false, message: 'Cannot delete Main Administrator' });
      return;
    }

    if (String(user._id) === String(req.user?.id || req.user?._id)) {
      res.status(400).json({ success: false, message: 'Cannot delete your own active account' });
      return;
    }

    if (user.branchId && !assertBranchActionPermission(req, res, 'staff', 'DELETE', user.branchId)) {
      return;
    }

    if (req.user?.role !== 'MAIN_ADMIN' && user.role === 'BRANCH_ADMIN') {
      res.status(403).json({ success: false, message: 'Forbidden: Cannot delete Branch Administrator accounts' });
      return;
    }

    await withTenant('PP', () => User.findByIdAndDelete(req.params.id));
    invalidateUserAuthCache(String(req.params.id));
    await archiveDeletedRecord({
      tenant: '',
      branchId: user.branchId || null,
      sourcePage: 'Staff',
      entityType: 'USER',
      originalId: user._id,
      recordLabel: `${user.name} (@${user.username})`,
      req,
      summaryLines: [
        `Role: ${user.role}`,
        user.phone ? `Phone: ${user.phone}` : ''
      ],
      snapshot: { ...user.toObject(), passwordHash: '[REDACTED]', password: '[REDACTED]' }
    });
    res.json({ success: true, message: `Staff member ${user.name} deleted successfully` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
