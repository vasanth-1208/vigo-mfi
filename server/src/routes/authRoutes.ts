import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User } from '../models/User';
import { Branch } from '../models/Branch';
import { Settings } from '../models/Settings';
import { ENV } from '../config/env';
import {
  authenticate,
  invalidateUserAuthCache,
  markUserLoggedIn,
  markUserOffline,
  sanitizeUserLocationInput,
  updateUserLiveLocation
} from '../middleware/auth';
import { withTenant } from '../config/tenantContext';

const router = Router();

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
    const { username, password, clientType } = req.body;
    if (!username || !password) {
      res.status(400).json({ success: false, message: 'Username and password are required' });
      return;
    }

    const cleanUsername = String(username || '').trim().toLowerCase();
    const user = await withTenant('PP', () =>
      User.findOne({ username: cleanUsername, active: true }).populate('branchId')
    );
    if (!user) {
      res.status(401).json({ success: false, message: 'Invalid username or password' });
      return;
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      res.status(401).json({ success: false, message: 'Invalid username or password' });
      return;
    }

    const branchObj = user.branchId as any;
    const branchIdStr = branchObj ? ((branchObj._id || branchObj).toString()) : null;

    // Session Security Policy:
    // - ONLY Mobile installed PWA gets 5-day persistent session (5d); Laptop/Desktop PWAs and all browsers get 6 hours (6h).
    const isPwaClient = clientType === 'PWA' && !isDesktopClientRequest(req);
    const resolvedClientType = isPwaClient ? 'PWA' : 'BROWSER';
    const expiresIn = isPwaClient ? '5d' : '6h';

    const token = jwt.sign(
      {
        id: user._id.toString(),
        username: user.username,
        name: user.name,
        role: user.role,
        branchId: branchIdStr,
        tv: typeof (user as any).tokenVersion === 'number' ? (user as any).tokenVersion : 1
      },
      ENV.JWT_SECRET,
      { expiresIn }
    );

    await markUserLoggedIn(
      user._id.toString(),
      resolvedClientType,
      sanitizeUserLocationInput(req.body?.location || req.headers['x-user-location'])
    );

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
        collectionsViewMode: user.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN'
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/me', authenticate, async (req: Request, res: Response) => {
  try {
    const user = await withTenant('PP', () =>
      User.findById(req.user?.id).select('-passwordHash').populate('branchId')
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
        collectionsViewMode: user.collectionsViewMode === 'CLASSIC' ? 'CLASSIC' : 'MODERN'
      }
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
    if (uid) {
      await markUserOffline(uid, loc);
      invalidateUserAuthCache(uid);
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
    const result = await withTenant('PP', () =>
      User.updateMany({}, { $inc: { tokenVersion: 1 }, $set: { isExplicitlyOffline: true } })
    );
    await markUserOffline();
    invalidateUserAuthCache();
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
