import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Lock, User, AlertCircle, ArrowRight, Eye, EyeOff, ShieldCheck, Loader2, WifiOff } from 'lucide-react';
import { api, ApiError, isOfflineOrNetworkError } from '../services/api';
import { useAuth } from '../context/appContexts';
import { isMobilePwa, isPwa } from '../utils/authStorage';
import { saveOfflineAuthCredential, verifyOfflineLogin } from '../utils/offlineDb';
import { getFreshLiveGps } from '../utils/location';
import { getDeviceModelLabel } from '../utils/deviceInfo';

export const Login: React.FC = () => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { login, user, token, loading: authLoading, isOnline } = useAuth();
  const navigate = useNavigate();
  const isStandalonePwa = isPwa();
  const isPwaApp = isMobilePwa();

  useEffect(() => {
    if (!authLoading && token && user) {
      navigate(user.role === 'COLLECTION_STAFF' ? '/collections' : '/', { replace: true });
    }
  }, [authLoading, token, user, navigate]);

  useEffect(() => {
    // Silently pre-warm cloud backend container on login screen load when online
    if (navigator.onLine) {
      api.pingHealth();
    }
  }, []);

  if (authLoading || (token && user)) {
    return (
      <div className="min-h-screen bg-[#0b1710] flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3 text-emerald-100">
          <Loader2 className="w-8 h-8 animate-spin text-[#ecc26a]" />
          <p className="text-xs font-semibold tracking-wide">Checking active session...</p>
        </div>
      </div>
    );
  }

  const handleOfflineFallback = async (uname: string, pwd: string): Promise<boolean> => {
    const offRes = await verifyOfflineLogin(uname, pwd);
    if (offRes.success && offRes.token && offRes.user) {
      login(offRes.token, offRes.user, isPwaApp, true);
      navigate(offRes.user.role === 'COLLECTION_STAFF' ? '/collections' : '/', { replace: true });
      return true;
    }
    setError(offRes.message || 'Offline verification failed. First-time login requires internet.');
    return false;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    const cleanUsername = username.trim();

    // If browser is offline, perform instant local cryptographic login for previously signed-in device users
    if (!navigator.onLine) {
      await handleOfflineFallback(cleanUsername, password);
      setLoading(false);
      return;
    }

    let attempts = 0;
    while (attempts < 3) {
      try {
        const freshLoc = getFreshLiveGps(2 * 60 * 1000);
        const deviceLabel = await getDeviceModelLabel();
        const res = await api.login({
          username: cleanUsername,
          password,
          clientType: isPwaApp ? 'PWA' : 'BROWSER',
          ...(deviceLabel ? { deviceLabel } : {}),
          ...(freshLoc ? { location: freshLoc } : {})
        });
        if (res.success && res.token && res.user) {
          // Persist salted PBKDF2 offline verifier so this user can unlock even without internet later
          await saveOfflineAuthCredential(cleanUsername, password, res.token, res.user);
          login(res.token, res.user, isPwaApp, false);
          setLoading(false);
          if (res.user.role === 'COLLECTION_STAFF') {
            navigate('/collections', { replace: true });
          } else {
            navigate('/', { replace: true });
          }
          return;
        } else {
          setError(res.message || 'Login failed. Please check your credentials.');
          setLoading(false);
          return;
        }
      } catch (err: any) {
        // Never fallback to offline login if the server explicitly rejected with 401 or 429 lockout
        if (err instanceof ApiError && (err.status === 401 || err.status === 429)) {
          setError(err.status === 429 ? err.message : 'Invalid username or password');
          setLoading(false);
          return;
        }

        const isNetErr = isOfflineOrNetworkError(err);
        if (isNetErr && attempts < 1) {
          attempts++;
          setError('Connecting to server (checking network)...');
          await new Promise((r) => setTimeout(r, 2500));
          continue;
        }

        // Network unreachable / timeout: try local offline device login seamlessly
        if (isNetErr) {
          const unlocked = await handleOfflineFallback(cleanUsername, password);
          setLoading(false);
          if (unlocked) return;
          return;
        }

        setError(err.message || 'Sign in failed. Please try again.');
        setLoading(false);
        return;
      }
    }
    setLoading(false);
  };

  return (
    <div className="min-h-screen bg-[#0b1710] bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-emerald-950/35 via-[#0b1710] to-[#060f0a] flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-[#112419] border border-emerald-900/50 rounded-3xl shadow-2xl shadow-black/80 p-5 sm:p-8 space-y-6 relative overflow-hidden backdrop-blur-xs">
        {/* Subtle decorative glow */}
        <div className="absolute -top-24 -left-24 w-48 h-48 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-24 -right-24 w-48 h-48 bg-[#ecc26a]/10 rounded-full blur-3xl pointer-events-none" />

        {/* Brand Header with Logo */}
        <div className="text-center space-y-3 relative z-10">
          <div className="inline-flex px-5 py-3 rounded-2xl bg-[#f4fbf6] border border-[#ecc26a]/45 shadow-xl shadow-black/40 mx-auto">
            <img src="/logo.png" alt="VIGO Micro Finance Logo" className="h-16 w-auto object-contain drop-shadow-xs" />
          </div>
          <div>
            <h1 className="text-2xl font-black text-emerald-50 tracking-tight">VIGO Micro Finance</h1>
            <p className="text-xs text-emerald-200/70 mt-1 font-medium tracking-wide">
              Integrated Core Banking &amp; Financial Management
            </p>
          </div>
        </div>

        {/* Offline Mode Banner */}
        {!isOnline && (
          <div className="flex items-center gap-2 p-3 bg-[#ecc26a]/15 border border-[#ecc26a]/35 text-[#f6e3af] rounded-xl text-xs font-medium relative z-10">
            <WifiOff className="w-4 h-4 shrink-0 text-[#ecc26a]" />
            <span>
              Offline Mode: Previously logged-in staff can unlock cached routes locally using their password.
            </span>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div className="flex items-center gap-2 p-3 bg-rose-500/10 border border-rose-500/20 text-rose-300 rounded-xl text-xs font-medium relative z-10">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
            <span>{error}</span>
          </div>
        )}

        {/* Login Form */}
        <form onSubmit={handleSubmit} className="space-y-4 relative z-10">
          <div>
            <label htmlFor="login-username" className="block text-xs font-semibold text-emerald-100/90 uppercase tracking-wider mb-1.5">
              Username
            </label>
            <div className="relative">
              <User strokeWidth={2.25} className="login-input-icon w-4 h-4 text-[#164b29] absolute left-3.5 top-1/2 -translate-y-1/2 z-10 pointer-events-none" />
              <input
                id="login-username"
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter username"
                className="login-input w-full bg-[#f4fbf6] border border-[#cde0d3] rounded-xl pl-10 pr-4 py-2.5 text-sm font-semibold text-[#0c2215] placeholder-[#5c7a67] focus:outline-none focus:border-[#ecc26a] focus:ring-2 focus:ring-[#ecc26a]/50 shadow-inner transition"
              />
            </div>
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-semibold text-emerald-100/90 uppercase tracking-wider mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock strokeWidth={2.25} className="login-input-icon w-4 h-4 text-[#164b29] absolute left-3.5 top-1/2 -translate-y-1/2 z-10 pointer-events-none" />
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="login-input w-full bg-[#f4fbf6] border border-[#cde0d3] rounded-xl pl-10 pr-11 py-2.5 text-sm font-semibold text-[#0c2215] placeholder-[#5c7a67] focus:outline-none focus:border-[#ecc26a] focus:ring-2 focus:ring-[#ecc26a]/50 shadow-inner transition"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="login-icon-btn absolute right-2.5 top-1/2 -translate-y-1/2 z-10 p-1.5 rounded-lg text-[#164b29] hover:text-[#0d2f1a] hover:bg-[#dcebe0] transition cursor-pointer"
              >
                {showPassword ? <EyeOff strokeWidth={2.25} className="w-4 h-4" /> : <Eye strokeWidth={2.25} className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full mt-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] border border-[#ecc26a]/35 text-white font-bold py-3 rounded-xl text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-950/50 transition disabled:opacity-50 cursor-pointer"
          >
            {loading ? (
              <span>Authenticating...</span>
            ) : (
              <>
                <span>Sign In to System</span>
                <ArrowRight className="w-4 h-4 text-[#ecc26a] font-bold" />
              </>
            )}
          </button>
        </form>

        <div className="pt-2 text-center relative z-10 border-t border-emerald-900/40 space-y-1">
          <p className="text-[11px] text-emerald-200/70 flex items-center justify-center gap-1.5 font-medium">
            <ShieldCheck className="w-3.5 h-3.5 text-[#ecc26a] shrink-0" />
            {isPwaApp
              ? 'Mobile PWA Mode: 5-Day Persistent Session'
              : isStandalonePwa
                ? 'Desktop PWA Mode: 6h Session (Auto-Logout on Window Close)'
                : 'Web Browser: 6h Session (Auto-Logout on Tab Close)'}
          </p>
          <p className="text-[10px] text-emerald-200/45">
            VIGO MFI Core Banking • Authorized Access Only
          </p>
        </div>
      </div>
    </div>
  );
};
