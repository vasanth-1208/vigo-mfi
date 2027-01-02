import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User } from '../models/User';
import { Branch } from '../models/Branch';
import { Settings } from '../models/Settings';
import { Notification } from '../models/Notification';
import { PushSubscription } from '../models/PushSubscription';
import { ENV } from '../config/env';
import {
  authenticate,
  invalidateUserAuthCache,
  markUserLoggedIn,
  markUserOffline,
  sanitizeUserLocationInput,
  updateUserLiveLocation
} from '../middleware/auth';
import { withPrimary } from '../config/tenantContext';
import { extractClientIp, extractDeviceSummary, recordSecurityEvent } from '../utils/securityLogger';

const router = Router();

// Short sliding-window wrong-password rate limiter (no permanent DB lockout)
const LOGIN_FAIL_WINDOW_MS = 2 * 60 * 1000;
const LOGIN_MAX_FAILS = 5;
const LOGIN_COOLDOWN_MS = 90 * 1000;
const LOGIN_FAIL_TRACKER = new Map<string, { fails: number; firstAt: number; blockedUntil: number }>();

// Second limiter keyed by username only: client IP headers can be spoofed.
const USER_FAIL_WINDOW_MS = 10 * 60 * 1000;
const USER_MAX_FAILS = 20;
const USER_FAIL_TRACKER = new Map<string, { fails: number; firstAt: number; blockedUntil: number }>();

function noteUsernameFailure(username: string, now: number): void {
  const prev = USER_FAIL_TRACKER.get(username);
  const inWindow = Boolean(prev && now - prev.firstAt < USER_FAIL_WINDOW_MS);
  const fails = inWindow ? prev!.fails + 1 : 1;
  if (USER_FAIL_TRACKER.size > 5000) USER_FAIL_TRACKER.clear();
  USER_FAIL_TRACKER.set(username, {
    fails,
    firstAt: inWindow ? prev!.firstAt : now,
    blockedUntil: fails >= USER_MAX_FAILS ? now + LOGIN_COOLDOWN_MS : 0
  });
}

function formatSafePendingPwd(user: any) {
  const p = user?.pendingPasswordChange;
  if (!p || !p.requestedAt) return null;
  return {
    requestedAt: new Date(p.requestedAt).toISOString(),
    deviceModel: String(p.deviceModel || ''),
    ipAddress: String(p.ipAddress || '')
  };
}

/**
 * Returns true when the login/setup request originates from a desktop/laptop OS or
 * desktop Chromium Client Hint (`sec-ch-ua-mobile: ?0`), so extended PWA sessions are
 * restricted strictly to mobile/tablet PWAs.
 */
function isDesktopClientRequest(req: Request): boolean {
  const chMobile = String(req.headers['sec-ch-ua-mobile'] || '').trim();
  if (chMobile === '?0') return true;
  const ua = String(req.headers['user-agent'] || '');
  const isExplicitMobileUa = /(Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile)/i.test(ua);
  if (!isExplicitMobileUa && /(Windows NT|Win64|WOW64|CrOS|X11;\s*Linux)/i.test(ua)) {
    return true;
  }
  return false;
}

// Check if system has been initialized with an admin
router.get('/setup-status', async (req: Request, res: Response) => {
  try {
    const [adminCount, totalUsers, branchCount] = await Promise.all([
      User.countDocuments({ role: 'MAIN_ADMIN' }),
      User.countDocuments(),
      Branch.countDocuments()
    ]);
    res.json({
      success: true,
      isInitialized: adminCount > 0,
      totalUsers,
      branchCount
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Setup initial Main Admin account (only allowed when no MAIN_ADMIN exists)
router.post('/setup-initial', async (req: Request, res: Response) => {
  try {
    const adminCount = await User.countDocuments({ role: 'MAIN_ADMIN' });
    if (adminCount > 0) {
      res.status(403).json({
        success: false,
        message: 'System is already initialized. Additional users must be created by an authenticated administrator.'
      });
      return;
    }

    const { username, password, name, phone, branchCode, branchName, clientType } = req.body;
    if (!username || !password || !name) {
      res.status(400).json({ success: false, message: 'Username, password, and full name are required' });
      return;
    }

    if (password.length < 6) {
      res.status(400).json({ success: false, message: 'Password must be at least 6 characters' });
      return;
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // Create Main Admin
    const user = await User.create({
      username: username.toLowerCase().trim(),
      passwordHash,
      name: name.trim(),
      role: 'MAIN_ADMIN',
      branchId: null,
      phone: phone ? phone.trim() : ''
    });

    // Optionally create initial branch if specified
    if (branchCode && branchName) {
      const branchExists = await Branch.findOne({ code: branchCode.toUpperCase().trim() });
      if (!branchExists) {
        await Branch.create({
          code: branchCode.toUpperCase().trim(),
          name: branchName.trim(),
          cashBalance: 0,
          bankBalance: 0
        });
      }
    }

    // Ensure default settings exist in DB if not already present
    const settingsExists = await Settings.findOne();
    if (!settingsExists) {
      await Settings.create({
        fuelPricePerLiter: 0,
        fuelMileageKmPerLiter: 0,
        fuelRatePerKm: 0,
        docChargesPercent: 6.0,
        earlySettlementTiers: []
      });
    }

    // Determine session lifetime: ONLY mobile installed PWA gets 5 days; desktop PWAs & browsers get 6 hours
    const isPwaClient = clientType === 'PWA' && !isDesktopClientRequest(req);
    const expiresIn = isPwaClient ? '5d' : '6h';

    // Generate JWT token
    const token = jwt.sign(
      {
        id: user._id.toString(),
        username: user.username,
        name: user.name,
        role: user.role,
        branchId: null,
        tv: typeof (user as any).tokenVersion === 'number' ? (user as any).tokenVersion : 1
      },
      ENV.JWT_SECRET,
      { expiresIn }
    );

    res.status(201).json({
      success: true,
      message: 'Initial administrator created successfully',
      token,
      user: {
        id: user._id,
        username: user.username,
        name: user.name,
        role: user.role,
        phone: user.phone
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/login', async (req: Request, res: Response) => {
  try {
    const { username, password, clientType, deviceLabel } = req.body;
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      res.status(400).json({ success: false, message: 'Username and password are required' });
      return;
    }

    const cleanUsername = String(username || '').trim().toLowerCase();
    const isPwaAttempt = clientType === 'PWA' && !isDesktopClientRequest(req);
    const attemptClientType = isPwaAttempt ? 'PWA' : 'BROWSER';
    const ipAddress = extractClientIp(req);
    const deviceModel = extractDeviceSummary(req, deviceLabel);
    const rateKey = `${ipAddress || 'unknown'}:${cleanUsername}`;
    const nowMs = Date.now();
    const failEntry = LOGIN_FAIL_TRACKER.get(rateKey);
    const blockedUntil = Math.max(failEntry?.blockedUntil || 0, USER_FAIL_TRACKER.get(cleanUsername)?.blockedUntil || 0);
    if (blockedUntil > nowMs) {
      const waitSecs = Math.max(1, Math.ceil((blockedUntil - nowMs) / 1000));
      void recordSecurityEvent({
        eventType: 'LOGIN_FAILED',
        req,
        targetUsername: cleanUsername,
        clientType: attemptClientType,
        deviceModel,
        ipAddress,
        details: `Rate-limited (${waitSecs}s cooldown after repeated wrong password tries)`
      });
      res.status(429).json({
        success: false,
        message: `Too many wrong password attempts. Please wait ${waitSecs} seconds before trying again.`
      });
      return;
    }

    const user = await withPrimary(() =>
      User.findOne({ username: cleanUsername }).populate('branchId')
    );
    if (!user) {
      const prevFails = failEntry && nowMs - failEntry.firstAt < LOGIN_FAIL_WINDOW_MS ? failEntry.fails + 1 : 1;
      const firstAt = failEntry && nowMs - failEntry.firstAt < LOGIN_FAIL_WINDOW_MS ? failEntry.firstAt : nowMs;
      noteUsernameFailure(cleanUsername, nowMs);
      LOGIN_FAIL_TRACKER.set(rateKey, {
        fails: prevFails,
        firstAt,
        blockedUntil: prevFails >= LOGIN_MAX_FAILS ? nowMs + LOGIN_COOLDOWN_MS : 0
      });
      void recordSecurityEvent({
        eventType: 'LOGIN_FAILED',
        req,
        targetUsername: cleanUsername,
        clientType: attemptClientType,
        deviceModel,
        ipAddress,
        details: 'Unknown username'
      });
      res.status(401).json({ success: false, message: 'Invalid username or password' });
      return;
    }

    if (!user.active) {
      void recordSecurityEvent({
        eventType: 'LOGIN_FAILED',
        req,
        targetUserId: user._id,
        targetUsername: user.username,
        targetName: user.name,
        targetRole: user.role,
        branchId: (user.branchId as any)?._id || user.branchId || null,
        clientType: attemptClientType,
        deviceModel,
        ipAddress,
        details: 'Account deactivated'
      });
      res.status(401).json({ success: false, message: 'Account has been deactivated' });
      return;
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      const prevFails = failEntry && nowMs - failEntry.firstAt < LOGIN_FAIL_WINDOW_MS ? failEntry.fails + 1 : 1;
      const firstAt = failEntry && nowMs - failEntry.firstAt < LOGIN_FAIL_WINDOW_MS ? failEntry.firstAt : nowMs;
      const hitCooldown = prevFails >= LOGIN_MAX_FAILS;
      noteUsernameFailure(cleanUsername, nowMs);
      LOGIN_FAIL_TRACKER.set(rateKey, {
        fails: prevFails,
        firstAt,
        blockedUntil: hitCooldown ? nowMs + LOGIN_COOLDOWN_MS : 0
      });
      void recordSecurityEvent({
        eventType: 'LOGIN_FAILED',
        req,
        targetUserId: user._id,
        targetUsername: user.username,
        targetName: user.name,
        targetRole: user.role,
        branchId: (user.branchId as any)?._id || user.branchId || null,
        clientType: attemptClientType,
        deviceModel,
        ipAddress,
        details: hitCooldown
          ? `Wrong password (${prevFails}/${LOGIN_MAX_FAILS}; 90s cooldown triggered)`
          : `Wrong password (attempt ${prevFails}/${LOGIN_MAX_FAILS})`
      });
      res.status(401).json({ success: false, message: 'Invalid username or password' });
      return;
    }

    LOGIN_FAIL_TRACKER.delete(rateKey);
    USER_FAIL_TRACKER.delete(cleanUsername);

    const branchObj = user.branchId as any;
    const branchIdStr = branchObj ? ((branchObj._id || branchObj).toString()) : null;

    // Session Security Policy:
    // - ONLY Mobile installed PWA gets 5-day persistent session (5d); Laptop/Desktop PWAs and all browsers get 6 hours (6h).
    // - Single Active Session per User ID: bump tokenVersion on login so any prior device/browser is logged out immediately.
    const isPwaClient = isPwaAttempt;
    const resolvedClientType = attemptClientType;
    const expiresIn = isPwaClient ? '5d' : '6h';
    const nextTokenVersion = (typeof (user as any).tokenVersion === 'number' ? (user as any).tokenVersion : 1) + 1;

    const token = jwt.sign(
      {
        id: user._id.toString(),
        username: user.username,
        name: user.name,
        role: user.role,
        branchId: branchIdStr,
        tv: nextTokenVersion
      },
      ENV.JWT_SECRET,
      { expiresIn }
    );

    await markUserLoggedIn(
      user._id.toString(),
      resolvedClientType,
      sanitizeUserLocationInput(req.body?.location || req.headers['x-user-location']),
      { deviceModel, ipAddress, tokenVersion: nextTokenVersion }
    );
    invalidateUserAuthCache(user._id.toString());

    void recordSecurityEvent({
      eventType: 'LOGIN_SUCCESS',
      req,
      targetUserId: user._id,
      targetUsername: user.username,
      targetName: user.name,
      targetRole: user.role,
      branchId: branchIdStr,
      actorUserId: user._id,
      actorUsername: user.username,
      actorName: user.name,
      clientType: resolvedClientType,
      deviceModel,
      ipAddress,
      details: `Signed in (${expiresIn} session; single active session)`
    });

    res.json({
      success: true,
      token,
      expiresIn,
      clientType: resolvedClientType,
      user: {
        id: user._id.toString(),
        _id: user._id.toString(),
        username: user.username,
        name: user.name,
        role: user.role,
        branchId: branchIdStr,
        branch: branchObj && typeof branchObj === 'object' ? branchObj : null,
        phone: user.phone,
        allowedPages: user.allowedPages || [],
        branchPermissions: user.branchPermissions || {},
        collectionsViewMode: user.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN',
        messageLanguage: user.messageLanguage === 'TA' ? 'TA' : 'EN',
        autoLogoutMinutes: typeof user.autoLogoutMinutes === 'number' ? user.autoLogoutMinutes : 0,
        forcePasswordChange: Boolean(user.forcePasswordChange),
        pendingPasswordChange: formatSafePendingPwd(user)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/me', authenticate, async (req: Request, res: Response) => {
  try {
    const user = await withPrimary(() =>
      User.findById(req.user?.id).select('-passwordHash -pendingPasswordChange.passwordHash').populate('branchId')
    );
    if (!user || !user.active) {
      res.status(401).json({ success: false, message: 'User account not found or deactivated' });
      return;
    }
    const branchObj = user.branchId as any;
    const branchIdStr = branchObj ? ((branchObj._id || branchObj).toString()) : null;
    res.json({
      success: true,
      user: {
        id: user._id.toString(),
        _id: user._id.toString(),
        username: user.username,
        name: user.name,
        role: user.role,
        branchId: branchIdStr,
        branch: branchObj && typeof branchObj === 'object' ? branchObj : null,
        phone: user.phone,
        allowedPages: user.allowedPages || [],
        branchPermissions: user.branchPermissions || {},
        collectionsViewMode: user.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN',
        messageLanguage: user.messageLanguage === 'TA' ? 'TA' : 'EN',
        autoLogoutMinutes: typeof user.autoLogoutMinutes === 'number' ? user.autoLogoutMinutes : 0,
        forcePasswordChange: Boolean(user.forcePasswordChange),
        pendingPasswordChange: formatSafePendingPwd(user)
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Self-service password change (requires Manager/Admin approval for non-Main-Admin roles)
router.post('/change-password', authenticate, async (req: Request, res: Response) => {
  try {
    const uid = String(req.user?.id || req.user?._id || '');
    const { currentPassword, newPassword, clientType, deviceLabel } = req.body || {};
    if (!currentPassword || !newPassword) {
      res.status(400).json({ success: false, message: 'Current password and new password are required' });
      return;
    }
    const cleanNewPwd = String(newPassword).trim();
    if (cleanNewPwd.length < 6) {
      res.status(400).json({ success: false, message: 'New password must be at least 6 characters' });
      return;
    }

    const user = await withPrimary(() => User.findById(uid).populate('branchId'));
    if (!user || !user.active) {
      res.status(401).json({ success: false, message: 'User account not found or deactivated' });
      return;
    }

    const isMatch = await bcrypt.compare(String(currentPassword), user.passwordHash);
    if (!isMatch) {
      res.status(400).json({ success: false, message: 'Current password is incorrect' });
      return;
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(cleanNewPwd, salt);
    const branchObj = user.branchId as any;
    const branchIdStr = branchObj ? ((branchObj._id || branchObj).toString()) : null;
    const resolvedDevice = extractDeviceSummary(req, deviceLabel);
    const resolvedIp = extractClientIp(req);

    // Main Admin updates password directly; all other roles require Admin approval
    if (user.role === 'MAIN_ADMIN') {
      const nextTokenVersion = (typeof user.tokenVersion === 'number' ? user.tokenVersion : 1) + 1;
      await withPrimary(() =>
        User.updateOne(
          { _id: user._id },
          {
            $set: {
              passwordHash,
              forcePasswordChange: false,
              pendingPasswordChange: null,
              tokenVersion: nextTokenVersion
            }
          }
        )
      );
      invalidateUserAuthCache(uid);

      const isPwaClient = clientType === 'PWA' && !isDesktopClientRequest(req);
      const expiresIn = isPwaClient ? '5d' : '6h';

      const freshToken = jwt.sign(
        {
          id: user._id.toString(),
          username: user.username,
          name: user.name,
          role: user.role,
          branchId: branchIdStr,
          tv: nextTokenVersion
        },
        ENV.JWT_SECRET,
        { expiresIn }
      );

      void recordSecurityEvent({
        eventType: 'PASSWORD_CHANGED',
        req,
        targetUserId: user._id,
        targetUsername: user.username,
        targetName: user.name,
        targetRole: user.role,
        branchId: branchIdStr,
        deviceModel: resolvedDevice,
        ipAddress: resolvedIp,
        details: 'Main Admin updated own password (older sessions invalidated)'
      });

      res.json({
        success: true,
        pendingApproval: false,
        message: 'Password updated successfully.',
        token: freshToken
      });
      return;
    }

    const requestedAt = new Date();
    await withPrimary(() =>
      User.updateOne(
        { _id: user._id },
        {
          $set: {
            pendingPasswordChange: {
              passwordHash,
              requestedAt,
              deviceModel: resolvedDevice,
              ipAddress: resolvedIp
            }
          }
        }
      )
    );

    const approverRoles =
      user.role === 'BRANCH_ADMIN'
        ? ['MAIN_ADMIN']
        : ['MAIN_ADMIN', 'BRANCH_ADMIN'];

    await withPrimary(() =>
      Notification.create({
        recipientRoles: approverRoles,
        recipientBranchId: branchObj?._id || null,
        type: 'SYSTEM',
        title: 'Password Change Approval Needed',
        message: `${user.name} (@${user.username}) requested to change their password from ${resolvedDevice || 'device'}.`,
        link: `/staff/${user._id}`,
        relatedEntityId: user._id.toString(),
        actorId: user._id,
        actorName: user.name,
        actorBranchName: branchObj?.name || ''
      })
    ).catch(() => {});

    void recordSecurityEvent({
      eventType: 'PASSWORD_CHANGE_REQUESTED',
      req,
      targetUserId: user._id,
      targetUsername: user.username,
      targetName: user.name,
      targetRole: user.role,
      branchId: branchIdStr,
      deviceModel: resolvedDevice,
      ipAddress: resolvedIp,
      details: 'Submitted password change request awaiting Admin approval'
    });

    res.json({
      success: true,
      pendingApproval: true,
      pendingPasswordChange: {
        requestedAt: requestedAt.toISOString(),
        deviceModel: resolvedDevice,
        ipAddress: resolvedIp
      },
      message: 'Password change request submitted. Awaiting Admin approval.'
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Explicitly mark the signed-in user offline on manual logout (saving closing coordinates if available)
router.post('/logout', authenticate, async (req: Request, res: Response) => {
  try {
    const uid = String(req.user?.id || req.user?._id || '');
    const loc = sanitizeUserLocationInput(req.body?.location || req.body || req.headers['x-user-location']);
    const isAutoLogout = req.body?.reason === 'AUTO_LOGOUT';
    if (uid) {
      await markUserOffline(uid, loc);
      // Revoke the signed token so a copied JWT stops working after logout
      await withPrimary(() =>
        Promise.all([
          User.updateOne({ _id: uid }, { $inc: { tokenVersion: 1 } }),
          PushSubscription.deleteMany({ userId: uid })
        ])
      );
      invalidateUserAuthCache(uid);
      void recordSecurityEvent({
        eventType: isAutoLogout ? 'AUTO_LOGOUT' : 'LOGOUT',
        req,
        targetUserId: uid,
        targetUsername: req.user?.username,
        targetName: req.user?.name,
        targetRole: req.user?.role,
        branchId: req.user?.branchId || null,
        details: isAutoLogout ? 'Logged out due to inactivity auto-logout timer' : 'Signed out manually'
      });
    }
    res.json({ success: true, message: 'Logged out' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Mark tab/PWA closed or inactive with final known GPS coordinates (does not invalidate JWT)
router.post('/offline', authenticate, async (req: Request, res: Response) => {
  try {
    const uid = String(req.user?.id || req.user?._id || '');
    const loc = sanitizeUserLocationInput(req.body?.location || req.body || req.headers['x-user-location']);
    if (uid) {
      await markUserOffline(uid, loc);
    }
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Lightweight live coordinates update for currently active online users
router.post('/location', authenticate, async (req: Request, res: Response) => {
  try {
    const uid = String(req.user?.id || req.user?._id || '');
    const loc = sanitizeUserLocationInput(req.body?.location || req.body || req.headers['x-user-location']);
    if (!uid || !loc) {
      res.status(400).json({ success: false, message: 'Valid latitude and longitude are required' });
      return;
    }
    const hdrClient = String(req.headers['x-client-type'] || '').trim().toUpperCase() === 'PWA' ? 'PWA' : 'BROWSER';
    await updateUserLiveLocation(uid, hdrClient, loc);
    res.json({ success: true, lastLocation: { ...loc, updatedAt: new Date(loc.updatedAt).toISOString() } });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Force-logout every active user session across browsers and PWAs (MAIN_ADMIN only)
router.post('/logout-all', authenticate, async (req: Request, res: Response) => {
  try {
    if (req.user?.role !== 'MAIN_ADMIN') {
      res.status(403).json({ success: false, message: 'Forbidden: Only Main Admin can log out all users' });
      return;
    }
    const result = await withPrimary(() =>
      User.updateMany({}, { $inc: { tokenVersion: 1 }, $set: { isExplicitlyOffline: true } })
    );
    await withPrimary(() => PushSubscription.deleteMany({})).catch(() => {});
    await markUserOffline();
    invalidateUserAuthCache();
    void recordSecurityEvent({
      eventType: 'FORCE_LOGOUT_ALL',
      req,
      details: `Invalidated ${(result as any)?.modifiedCount ?? 0} user account(s)`
    });
    res.json({
      success: true,
      message: 'All user sessions have been invalidated. Everyone will be required to log in again.',
      modifiedCount: (result as any)?.modifiedCount ?? 0
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
