import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { User } from '../models/User';
import { Group } from '../models/Group';
import { Loan } from '../models/Loan';
import { Expense } from '../models/Expense';
import { FollowUp } from '../models/FollowUp';
import { Notification } from '../models/Notification';
import { authenticate, invalidateUserAuthCache, markUserOffline, resolveUserPresence } from '../middleware/auth';
import {
  assertBranchActionPermission,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { AuthSecurityLog } from '../models/AuthSecurityLog';
import { getAllTenantTargets, withTenant, withPrimary } from '../config/tenantContext';
import { validatePhone10 } from '../utils/phoneValidation';
import {
  canCallerManageTargetRole,
  getDefaultPagePermissionForRole,
  getUserPagePermission,
  isValidUserRole,
  ALL_PAGE_KEYS,
  extractBranchIdString,
  hasMinPermission,
  normalizePermissionLevel,
  sanitizeBranchPermissions,
  syncAllowedPagesFromBranchPermissions
} from '../utils/permissions';
import { resolveScopedBranchId } from '../utils/branchScope';
import { archiveDeletedRecord } from '../utils/auditLogger';
import { recordSecurityEvent } from '../utils/securityLogger';

const router = Router();

router.use(authenticate);

async function getFreshCallerPermissionUser(req: Request): Promise<any> {
  if (!req.user || req.user.role === 'MAIN_ADMIN') return req.user;
  const uid = String(req.user.id || req.user._id || '');
  if (!uid) return req.user;
  const doc = await withPrimary(() =>
    User.findById(uid).select('role branchId allowedPages branchPermissions').lean()
  );
  return doc || req.user;
}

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

    const users = await withPrimary(() =>
      User.find(query).select('-passwordHash -pendingPasswordChange.passwordHash').populate('branchId').sort({ name: 1 }).lean()
    );
    const canSeeSessionDetails =
      req.user?.role === 'MAIN_ADMIN' ||
      hasMinPermission(
        getUserPagePermission(req.user, 'staff', scopedBranch || extractBranchIdString(req.user?.branchId)),
        'VIEW'
      );
    const enrichedUsers = users.map((u: any) => {
      const full = { ...u, ...resolveUserPresence(u) };
      if (canSeeSessionDetails || String(u._id) === String(req.user?.id)) return full;
      return { ...full, lastLoginIp: null, lastDevice: null, lastLocation: null, pendingPasswordChange: null };
    });
    res.json({ success: true, users: enrichedUsers });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Single user detail (with live/last presence, device, IP & 7-day security logs for MAIN_ADMIN)
router.get('/:id', requirePagePermission('staff', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const userDoc = await withPrimary(() =>
      User.findById(req.params.id).select('-passwordHash -pendingPasswordChange.passwordHash').populate('branchId').lean()
    );
    if (!userDoc) {
      res.status(404).json({ success: false, message: 'User not found' });
      return;
    }
    if (userDoc.branchId && !assertBranchActionPermission(req, res, 'staff', 'VIEW', (userDoc.branchId as any)?._id || userDoc.branchId)) {
      return;
    }
    const enrichedUser = {
      ...userDoc,
      ...resolveUserPresence(userDoc)
    };
    let securityLogs: any[] = [];
    if (req.user?.role === 'MAIN_ADMIN') {
      securityLogs = await withPrimary(() =>
        AuthSecurityLog.find({ targetUserId: userDoc._id })
          .sort({ createdAt: -1 })
          .limit(30)
          .lean()
      );
    }
    res.json({ success: true, user: enrichedUser, securityLogs });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/', requirePagePermission('staff', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { username, password, name, role, branchId, phone, branchPermissions, collectionsViewMode, messageLanguage, autoLogoutMinutes, forcePasswordChange } = req.body;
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

    if (!isValidUserRole(role)) {
      res.status(400).json({ success: false, message: 'Invalid role' });
      return;
    }

    if (!canCallerManageTargetRole(req.user!.role, role)) {
      res.status(403).json({ success: false, message: 'Forbidden: Cannot create an account with equal or higher role than your own' });
      return;
    }

    const existing = await withPrimary(() => User.findOne({ username: cleanUsername }));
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

    const callerPermUser = await getFreshCallerPermissionUser(req);
    let sanitizedBp: Record<string, any> | undefined;
    let syncedAllowedPages: string[] | undefined;
    if (branchPermissions && typeof branchPermissions === 'object' && !Array.isArray(branchPermissions)) {
      sanitizedBp = sanitizeBranchPermissions(
        branchPermissions,
        req.user!.role,
        role,
        effectiveBranchId ? String(effectiveBranchId) : null,
        callerPermUser
      );
      syncedAllowedPages = syncAllowedPagesFromBranchPermissions(
        sanitizedBp,
        effectiveBranchId ? String(effectiveBranchId) : null
      );
    } else if (req.user?.role !== 'MAIN_ADMIN' && effectiveBranchId) {
      // Ensure omitted branchPermissions also stay strictly capped at the creator's own branch permissions
      const defaultMap: Record<string, string> = {};
      for (const k of ALL_PAGE_KEYS) {
        defaultMap[k] = getDefaultPagePermissionForRole(role, k, true);
      }
      const bidStr = String(effectiveBranchId);
      sanitizedBp = sanitizeBranchPermissions(
        { [bidStr]: defaultMap },
        req.user!.role,
        role,
        bidStr,
        callerPermUser
      );
      syncedAllowedPages = syncAllowedPagesFromBranchPermissions(sanitizedBp, bidStr);
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const resolvedViewMode = collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN';
    const resolvedMsgLang = messageLanguage === 'TA' ? 'TA' : 'EN';
    const parsedAutoLogout = Math.min(480, Math.max(0, Math.round(Number(autoLogoutMinutes || 0)) || 0));

    const user = await withPrimary(() =>
      User.create({
        username: cleanUsername,
        passwordHash,
        name: String(name).trim(),
        role,
        branchId: effectiveBranchId,
        phone: phoneCheck.value,
        collectionsViewMode: resolvedViewMode,
        messageLanguage: resolvedMsgLang,
        autoLogoutMinutes: parsedAutoLogout,
        forcePasswordChange: Boolean(forcePasswordChange),
        ...(sanitizedBp ? { branchPermissions: sanitizedBp, allowedPages: syncedAllowedPages } : {})
      })
    );

    void recordSecurityEvent({
      eventType: 'USER_CREATED',
      req,
      targetUserId: user._id,
      targetUsername: user.username,
      targetName: user.name,
      targetRole: user.role,
      branchId: effectiveBranchId,
      details: `Created account (${user.role})`
    });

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
        collectionsViewMode: user.collectionsViewMode || 'MODERN',
        messageLanguage: user.messageLanguage === 'TA' ? 'TA' : 'EN',
        autoLogoutMinutes: user.autoLogoutMinutes || 0,
        forcePasswordChange: Boolean(user.forcePasswordChange)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Update permissions for all users with a specific role (supports per-branch matrix & legacy allowedPages)
router.put('/role-permissions', requirePagePermission('staff', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { role, allowedPages, branchPermissions, targetPermissionBranchId, branchId, collectionsViewMode, messageLanguage } = req.body;
    const validViewMode = collectionsViewMode === 'CLASSIC' || collectionsViewMode === 'MODERN' ? collectionsViewMode : undefined;
    const validMsgLang = messageLanguage === 'TA' || messageLanguage === 'EN' ? messageLanguage : undefined;
    if (!role || (!Array.isArray(allowedPages) && (!branchPermissions || typeof branchPermissions !== 'object') && !validViewMode && !validMsgLang)) {
      res.status(400).json({ success: false, message: 'Role and permissions payload are required' });
      return;
    }

    if (!isValidUserRole(role)) {
      res.status(400).json({ success: false, message: 'Invalid role' });
      return;
    }

    if (!canCallerManageTargetRole(req.user!.role, role)) {
      res.status(403).json({ success: false, message: 'Forbidden: Cannot edit equal or higher role permissions' });
      return;
    }

    const scopeBranch = branchId || (getRequestTargetBranchId(req) !== 'ALL' ? getRequestTargetBranchId(req) : '');
    const filter: any = { role };
    if (req.user?.role !== 'MAIN_ADMIN') {
      const resolvedScope = resolveScopedBranchId(req, scopeBranch, 'staff');
      if (resolvedScope) filter.branchId = resolvedScope;
    } else if (scopeBranch && scopeBranch !== 'ALL') {
      filter.branchId = scopeBranch;
    }

    const callerId = String(req.user?.id || req.user?._id || '');
    const matchingUsers = (await withPrimary(() => User.find(filter))).filter(
      // Non-Main Admins can never rewrite their own permissions through a role-wide update
      (u) => req.user?.role === 'MAIN_ADMIN' || String(u._id) !== callerId
    );
    let modifiedCount = 0;

    const callerPermUser = await getFreshCallerPermissionUser(req);
    if (branchPermissions && typeof branchPermissions === 'object') {
      const scopeOwnBranchId = branchId && String(branchId) !== 'ALL' ? String(branchId) : '';
      const cleanIncoming = sanitizeBranchPermissions(branchPermissions, req.user!.role, role, scopeOwnBranchId || null, callerPermUser);
      const specificTabBranch = targetPermissionBranchId ? String(targetPermissionBranchId).trim() : '';

      await withPrimary(async () => {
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
            extractBranchIdString(u.branchId),
            callerPermUser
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
          if (validMsgLang) {
            u.messageLanguage = validMsgLang;
          }
          u.markModified('branchPermissions');
          await u.save();
          modifiedCount++;
        }
      });
    } else if (Array.isArray(allowedPages)) {
      const filteredPages = req.user?.role === 'MAIN_ADMIN'
        ? allowedPages
        : allowedPages.filter((p: string) =>
            p !== 'branches' &&
            p !== 'import' &&
            hasMinPermission(
              getUserPagePermission(callerPermUser, p, scopeBranch || extractBranchIdString(req.user?.branchId)),
              'VIEW'
            )
          );
      const sanitizedPages = filteredPages.length === 0 ? ['__NONE__'] : filteredPages;

      await withPrimary(async () => {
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
          if (validMsgLang) {
            u.messageLanguage = validMsgLang;
          }
          await u.save();
          modifiedCount++;
        }
      });
    } else if (validViewMode || validMsgLang) {
      await withPrimary(async () => {
        for (const u of matchingUsers) {
          if (req.user?.role !== 'MAIN_ADMIN') {
            if (u.branchId && !hasMinPermission(
              normalizePermissionLevel((req.user?.branchPermissions?.[extractBranchIdString(u.branchId)]?.staff) || 'NONE'),
              'EDIT'
            ) && String(u.branchId) !== String(req.user?.branchId)) {
              continue;
            }
          }
          if (validViewMode) u.collectionsViewMode = validViewMode;
          if (validMsgLang) u.messageLanguage = validMsgLang;
          await u.save();
          modifiedCount++;
        }
      });
    }

    invalidateUserAuthCache();
    void recordSecurityEvent({
      eventType: 'PERMISSION_CHANGED',
      req,
      targetRole: role,
      branchId: scopeBranch && scopeBranch !== 'ALL' ? scopeBranch : null,
      details: `Bulk permission update for role ${role} (${modifiedCount} user(s))`
    });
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
    const existing = await withPrimary(() => User.findById(req.params.id));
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
      if (!isSelf && !canCallerManageTargetRole(req.user!.role, existing.role)) {
        res.status(403).json({ success: false, message: 'Forbidden: Cannot edit an account with equal or higher role than your own' });
        return;
      }
    }

    const { username, name, role, branchId, phone, active, password, allowedPages, branchPermissions, collectionsViewMode, messageLanguage, autoLogoutMinutes, forcePasswordChange } = req.body;
    const updates: any = {};

    if (username !== undefined) {
      const cleanUsername = String(username || '').trim().toLowerCase();
      if (!cleanUsername || /\s/.test(cleanUsername)) {
        res.status(400).json({ success: false, message: 'Valid username without spaces is required' });
        return;
      }
      if (cleanUsername !== existing.username) {
        const duplicate = await withPrimary(() =>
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
    if (messageLanguage === 'TA' || messageLanguage === 'EN') {
      updates.messageLanguage = messageLanguage;
    }
    if (autoLogoutMinutes !== undefined && (req.user?.role === 'MAIN_ADMIN' || !isSelf)) {
      updates.autoLogoutMinutes = Math.min(480, Math.max(0, Math.round(Number(autoLogoutMinutes || 0)) || 0));
    }
    if (forcePasswordChange !== undefined && (req.user?.role === 'MAIN_ADMIN' || !isSelf)) {
      updates.forcePasswordChange = Boolean(forcePasswordChange);
    }

    const callerPermUser = await getFreshCallerPermissionUser(req);
    if (branchPermissions && typeof branchPermissions === 'object' && !Array.isArray(branchPermissions)) {
      if (req.user?.role === 'MAIN_ADMIN' || !isSelf) {
        const sanitizedBp = sanitizeBranchPermissions(
          branchPermissions,
          req.user!.role,
          effectiveRole,
          effectiveBranchId,
          callerPermUser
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
        const filtered = allowedPages.filter((p: string) =>
          p !== 'branches' &&
          p !== 'import' &&
          hasMinPermission(
            getUserPagePermission(callerPermUser, p, effectiveBranchId || extractBranchIdString(req.user?.branchId)),
            'VIEW'
          )
        );
        updates.allowedPages = filtered.length === 0 ? ['__NONE__'] : filtered;
      }
    }

    let hasPasswordReset = false;
    if (password !== undefined && String(password).length > 0) {
      if (isSelf && req.user?.role !== 'MAIN_ADMIN') {
        res.status(403).json({ success: false, message: 'Use Change Password to update your own password (requires approval).' });
        return;
      }
      const trimmedPwd = String(password).trim();
      if (trimmedPwd.length < 6) {
        res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
        return;
      }
      const salt = await bcrypt.genSalt(10);
      updates.passwordHash = await bcrypt.hash(trimmedPwd, salt);
      updates.pendingPasswordChange = null;
      updates.forcePasswordChange = false;
      updates.tokenVersion = (typeof existing.tokenVersion === 'number' ? existing.tokenVersion : 1) + 1;
      updates.isExplicitlyOffline = true;
      hasPasswordReset = true;
    }

    const user = await withPrimary(() =>
      User.findByIdAndUpdate(req.params.id, updates, { new: true }).select('-passwordHash -pendingPasswordChange.passwordHash').populate('branchId')
    );
    invalidateUserAuthCache(String(req.params.id));

    if (hasPasswordReset) {
      void recordSecurityEvent({
        eventType: 'PASSWORD_RESET',
        req,
        targetUserId: existing._id,
        targetUsername: updates.username || existing.username,
        targetName: updates.name || existing.name,
        targetRole: updates.role || existing.role,
        branchId: effectiveBranchId,
        details: 'Admin/Manager reset user password and invalidated active sessions'
      });
    }
    if (updates.branchPermissions || updates.allowedPages || updates.role) {
      void recordSecurityEvent({
        eventType: 'PERMISSION_CHANGED',
        req,
        targetUserId: existing._id,
        targetUsername: updates.username || existing.username,
        targetName: updates.name || existing.name,
        targetRole: updates.role || existing.role,
        branchId: effectiveBranchId,
        details: updates.role && updates.role !== existing.role
          ? `Role changed (${existing.role} -> ${updates.role}) & permissions updated`
          : 'Updated per-branch user permissions'
      });
    } else if (!hasPasswordReset) {
      const changedKeys = Object.keys(updates).filter((k) => k !== 'passwordHash');
      if (changedKeys.length > 0) {
        void recordSecurityEvent({
          eventType: 'USER_UPDATED',
          req,
          targetUserId: existing._id,
          targetUsername: updates.username || existing.username,
          targetName: updates.name || existing.name,
          targetRole: updates.role || existing.role,
          branchId: effectiveBranchId,
          details: `Updated: ${changedKeys.join(', ')}`
        });
      }
    }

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

      await Promise.all(getAllTenantTargets().map((t) => withTenant(t.key, syncStaffName)));
    }

    const enrichedUser = user ? { ...(user.toObject ? user.toObject() : user), ...resolveUserPresence(user) } : user;
    res.json({ success: true, user: enrichedUser, message: 'Staff profile updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Force-logout a single user across all browsers & PWAs (MAIN_ADMIN only)
router.post('/:id/force-logout', async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({ success: false, message: 'Forbidden: Only Main Admin can force-logout a user session' });
      return;
    }
    const target = await withPrimary(() => User.findById(req.params.id));
    if (!target) {
      res.status(404).json({ success: false, message: 'User not found' });
      return;
    }
    await withPrimary(() =>
      User.updateOne(
        { _id: target._id },
        { $inc: { tokenVersion: 1 }, $set: { isExplicitlyOffline: true } }
      )
    );
    await markUserOffline(String(target._id));
    invalidateUserAuthCache(String(target._id));
    void recordSecurityEvent({
      eventType: 'FORCE_LOGOUT_USER',
      req,
      targetUserId: target._id,
      targetUsername: target.username,
      targetName: target.name,
      targetRole: target.role,
      branchId: target.branchId || null,
      details: 'Main Admin terminated active sessions for this user'
    });
    res.json({
      success: true,
      message: `${target.name} has been logged out from all active devices and must sign in again.`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Approve a user's pending password change request (Admin-only: MAIN_ADMIN or BRANCH_ADMIN)
router.post('/:id/approve-password-change', requirePagePermission('staff', 'EDIT'), async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN' && req.user?.role !== 'BRANCH_ADMIN') {
      res.status(403).json({ success: false, message: 'Forbidden: Only Administrators can approve password change requests' });
      return;
    }
    const target = await withPrimary(() => User.findById(req.params.id));
    if (!target) {
      res.status(404).json({ success: false, message: 'User not found' });
      return;
    }
    if (!target.pendingPasswordChange?.passwordHash) {
      res.status(400).json({ success: false, message: 'No pending password change request for this user' });
      return;
    }
    if (String(target._id) === String(req.user?.id || req.user?._id)) {
      res.status(403).json({ success: false, message: 'Forbidden: You cannot approve your own password change request' });
      return;
    }
    if (target.branchId && !assertBranchActionPermission(req, res, 'staff', 'EDIT', target.branchId)) {
      return;
    }
    if (req.user?.role !== 'MAIN_ADMIN') {
      if (target.role === 'MAIN_ADMIN' || target.role === 'BRANCH_ADMIN') {
        res.status(403).json({ success: false, message: 'Forbidden: Only Main Admin can approve administrator password changes' });
        return;
      }
    }

    const nextTokenVersion = (typeof target.tokenVersion === 'number' ? target.tokenVersion : 1) + 1;
    await withPrimary(() =>
      User.updateOne(
        { _id: target._id },
        {
          $set: {
            passwordHash: target.pendingPasswordChange!.passwordHash,
            pendingPasswordChange: null,
            forcePasswordChange: false,
            tokenVersion: nextTokenVersion,
            isExplicitlyOffline: true
          }
        }
      )
    );
    await markUserOffline(String(target._id));
    invalidateUserAuthCache(String(target._id));

    await withPrimary(() =>
      Notification.create({
        recipientUserId: target._id,
        recipientRoles: [],
        type: 'SYSTEM',
        title: 'Password Change Approved',
        message: `Your password change request was approved by ${req.user?.name || 'Manager'}. Please sign in with your new password.`,
        link: '/login',
        actorId: req.user?.id ? new mongoose.Types.ObjectId(String(req.user.id)) : null,
        actorName: req.user?.name || ''
      })
    ).catch(() => {});

    void recordSecurityEvent({
      eventType: 'PASSWORD_CHANGED',
      req,
      targetUserId: target._id,
      targetUsername: target.username,
      targetName: target.name,
      targetRole: target.role,
      branchId: target.branchId || null,
      details: `Admin (${req.user?.name || 'Admin'}) approved user password change request`
    });

    res.json({
      success: true,
      message: `Password change approved for ${target.name}. Their existing sessions have been signed out.`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Reject a user's pending password change request (Admin-only: MAIN_ADMIN or BRANCH_ADMIN)
router.post('/:id/reject-password-change', requirePagePermission('staff', 'EDIT'), async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN' && req.user?.role !== 'BRANCH_ADMIN') {
      res.status(403).json({ success: false, message: 'Forbidden: Only Administrators can review password change requests' });
      return;
    }
    const target = await withPrimary(() => User.findById(req.params.id));
    if (!target) {
      res.status(404).json({ success: false, message: 'User not found' });
      return;
    }
    if (!target.pendingPasswordChange?.requestedAt) {
      res.status(400).json({ success: false, message: 'No pending password change request for this user' });
      return;
    }
    if (String(target._id) === String(req.user?.id || req.user?._id)) {
      res.status(403).json({ success: false, message: 'Forbidden: You cannot reject your own password change request' });
      return;
    }
    if (target.branchId && !assertBranchActionPermission(req, res, 'staff', 'EDIT', target.branchId)) {
      return;
    }
    if (req.user?.role !== 'MAIN_ADMIN') {
      if (target.role === 'MAIN_ADMIN' || target.role === 'BRANCH_ADMIN') {
        res.status(403).json({ success: false, message: 'Forbidden: Only Main Admin can review administrator password changes' });
        return;
      }
    }

    await withPrimary(() =>
      User.updateOne({ _id: target._id }, { $set: { pendingPasswordChange: null } })
    );

    await withPrimary(() =>
      Notification.create({
        recipientUserId: target._id,
        recipientRoles: [],
        type: 'SYSTEM',
        title: 'Password Change Request Rejected',
        message: `Your password change request was rejected by ${req.user?.name || 'Manager'}. Your previous password remains active.`,
        link: '/',
        actorId: req.user?.id ? new mongoose.Types.ObjectId(String(req.user.id)) : null,
        actorName: req.user?.name || ''
      })
    ).catch(() => {});

    void recordSecurityEvent({
      eventType: 'PASSWORD_CHANGE_REJECTED',
      req,
      targetUserId: target._id,
      targetUsername: target.username,
      targetName: target.name,
      targetRole: target.role,
      branchId: target.branchId || null,
      details: `Admin (${req.user?.name || 'Admin'}) rejected password change request`
    });

    res.json({
      success: true,
      message: `Password change request rejected for ${target.name}.`
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete user (Strictly MAIN_ADMIN only + DELETE permission on 'staff')
router.delete('/:id', requirePagePermission('staff', 'DELETE'), async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({ success: false, message: 'Forbidden: Only Main Admin can delete user accounts' });
      return;
    }
    const user = await withPrimary(() => User.findById(req.params.id));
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

    await withPrimary(() => User.findByIdAndDelete(req.params.id));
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
    void recordSecurityEvent({
      eventType: 'USER_DELETED',
      req,
      targetUserId: user._id,
      targetUsername: user.username,
      targetName: user.name,
      targetRole: user.role,
      branchId: user.branchId || null,
      details: 'User account permanently deleted by Main Admin'
    });
    res.json({ success: true, message: `Staff member ${user.name} deleted successfully` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
