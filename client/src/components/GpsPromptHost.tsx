import React, { useEffect, useRef, useState } from 'react';
import {
  MapPin,
  Navigation,
  AlertTriangle,
  WifiOff,
  CheckCircle2,
  X,
  ExternalLink,
  Loader2,
  ShieldAlert
} from 'lucide-react';
import {
  GpsUiPromptPayload,
  buildGoogleMapsUrl,
  setGpsAcquiringHandler,
  setGpsUiPromptHandler
} from '../utils/location';

interface PendingPrompt {
  payload: GpsUiPromptPayload;
  resolve: (accepted: boolean) => void;
}

export const GpsPromptHost: React.FC = () => {
  const [acquiring, setAcquiring] = useState(false);
  const [activePrompt, setActivePrompt] = useState<PendingPrompt | null>(null);
  const queueRef = useRef<PendingPrompt[]>([]);
  const activeRef = useRef<PendingPrompt | null>(null);

  useEffect(() => {
    const queue = queueRef.current;
    const showNext = () => {
      if (activeRef.current || queue.length === 0) return;
      const next = queue.shift() || null;
      activeRef.current = next;
      setActivePrompt(next);
    };

    setGpsAcquiringHandler((isAcq) => {
      setAcquiring(isAcq);
    });

    setGpsUiPromptHandler((payload) => {
      return new Promise<boolean>((resolve) => {
        queue.push({ payload, resolve });
        showNext();
      });
    });

    return () => {
      setGpsAcquiringHandler(null);
      setGpsUiPromptHandler(null);
      if (activeRef.current) {
        activeRef.current.resolve(false);
        activeRef.current = null;
      }
      while (queue.length > 0) {
        queue.shift()?.resolve(false);
      }
    };
  }, []);

  const finishPrompt = (accepted: boolean) => {
    const current = activeRef.current;
    if (!current) return;
    activeRef.current = null;
    setActivePrompt(null);
    current.resolve(accepted);
    if (queueRef.current.length > 0) {
      const next = queueRef.current.shift() || null;
      activeRef.current = next;
      setActivePrompt(next);
    }
  };

  useEffect(() => {
    if (!activePrompt) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        const current = activeRef.current;
        if (!current) return;
        activeRef.current = null;
        setActivePrompt(null);
        current.resolve(false);
        if (queueRef.current.length > 0) {
          const next = queueRef.current.shift() || null;
          activeRef.current = next;
          setActivePrompt(next);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activePrompt]);

  if (!activePrompt && !acquiring) return null;

  const p = activePrompt?.payload;

  return (
    <>
      {acquiring && !activePrompt && (
        <div className="fixed bottom-5 right-5 z-[110] pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-2xl bg-[#102418] text-emerald-50 border border-emerald-500/40 shadow-2xl">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
              <Loader2 className="w-4 h-4 text-emerald-300 animate-spin" />
            </div>
            <div className="text-xs leading-tight">
              <p className="font-black text-emerald-100">Locking GPS Location...</p>
              <p className="text-[11px] text-emerald-200/75 mt-0.5">Checking satellite &amp; network signal</p>
            </div>
          </div>
        </div>
      )}

      {p && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 backdrop-blur-xs p-4">
          <div className="bg-[#fffdfa] dark:bg-[#112419] border border-[#cde0d3] dark:border-emerald-800/70 rounded-2xl shadow-2xl max-w-md w-full overflow-hidden">
            {/* Header */}
            <div
              className={`px-5 py-3.5 border-b flex items-center justify-between ${
                p.kind === 'error'
                  ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900/60'
                  : p.kind === 'cached-fallback'
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900/60'
                    : p.kind === 'login-consent'
                      ? 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-900/60'
                      : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/60'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${
                    p.kind === 'error'
                      ? 'bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-700'
                      : p.kind === 'cached-fallback'
                        ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                        : p.kind === 'login-consent'
                          ? 'bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-700'
                          : 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                  }`}
                >
                  {p.kind === 'error' ? (
                    p.code === 1 ? (
                      <ShieldAlert className="w-4 h-4" />
                    ) : p.code === 2 ? (
                      <WifiOff className="w-4 h-4" />
                    ) : (
                      <AlertTriangle className="w-4 h-4" />
                    )
                  ) : p.kind === 'cached-fallback' ? (
                    <AlertTriangle className="w-4 h-4" />
                  ) : (
                    <Navigation className="w-4 h-4" />
                  )}
                </div>
                <div>
                  <h3 className="text-sm font-black text-stone-900 dark:text-stone-50">
                    {p.kind === 'login-consent'
                      ? 'Enable GPS for Field Collections?'
                      : p.kind === 'cached-fallback'
                        ? 'Weak GPS Signal Detected'
                        : p.kind === 'open-maps'
                          ? 'Open Customer Location'
                          : p.title}
                  </h3>
                  <p className="text-[11px] font-semibold text-stone-600 dark:text-stone-300">
                    {p.kind === 'login-consent'
                      ? 'Optional • You can ignore if logged in for other work'
                      : p.kind === 'cached-fallback'
                        ? 'Live lock timed out — saved fix available'
                        : p.kind === 'open-maps'
                          ? 'Google Maps Navigation'
                          : p.code === 1
                            ? 'Browser Location Permission Required'
                            : p.code === 2
                              ? 'Device Location / GPS Turned OFF'
                              : 'GPS Location Notice'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => finishPrompt(false)}
                className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-stone-500 dark:text-stone-400 cursor-pointer"
                aria-label="Close GPS dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4 text-xs text-stone-700 dark:text-stone-200">
              {p.kind === 'login-consent' && (
                <>
                  <p className="leading-relaxed">
                    Turn on GPS location now so <strong>Paid</strong> receipts lock immediately without waiting on your
                    route.
                  </p>
                  <div className="rounded-xl bg-stone-50 dark:bg-[#0c1b12] border border-stone-200 dark:border-emerald-900/60 p-3 text-[11px] text-stone-600 dark:text-stone-300">
                    If you logged in just to check reports, notifications, or other details, tap{' '}
                    <strong>Ignore for Now</strong>. You can always enable GPS anytime from the top of the{' '}
                    <strong>Collections</strong> page.
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => finishPrompt(false)}
                      className="px-3.5 py-2 rounded-xl border border-stone-300 dark:border-emerald-800 bg-white dark:bg-[#163020] text-stone-700 dark:text-stone-200 font-bold hover:bg-stone-100 dark:hover:bg-emerald-950/60 cursor-pointer"
                    >
                      Ignore for Now
                    </button>
                    <button
                      type="button"
                      onClick={() => finishPrompt(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black shadow-sm cursor-pointer"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      <span>Yes, Enable GPS</span>
                    </button>
                  </div>
                </>
              )}
              {p.kind === 'cached-fallback' && (
                <>
                  <p className="leading-relaxed">
                    Current GPS signal is weak or indoor lock timed out. You can use the last saved device location
                    below or cancel and step outside for a fresh signal.
                  </p>
                  <div className="rounded-xl bg-stone-50 dark:bg-[#0c1b12] border border-stone-200 dark:border-emerald-900/60 p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
                        Last Saved Coordinates
                      </span>
                      {typeof p.cached.accuracy === 'number' && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300">
                          ±{p.cached.accuracy}m accuracy
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-mono font-bold text-stone-900 dark:text-emerald-100 text-xs">
                        {p.cached.lat.toFixed(6)}, {p.cached.lng.toFixed(6)}
                      </span>
                      <a
                        href={buildGoogleMapsUrl(p.cached)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-700 dark:text-sky-400 hover:underline"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>View Map</span>
                      </a>
                    </div>
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <p className="text-[11px] text-stone-500 dark:text-stone-400">
                        Captured: <strong className="text-stone-700 dark:text-stone-300">{p.savedWhen}</strong>
                      </p>
                      {p.savedAgeText && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            p.isStaleOver30m
                              ? 'bg-rose-100 dark:bg-rose-900/50 text-rose-800 dark:text-rose-200 border border-rose-300 dark:border-rose-700'
                              : 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {p.savedAgeText}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800/70 p-2.5 flex items-start gap-2 text-[11px] font-bold text-rose-800 dark:text-rose-200">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>Ensure Phone Location is ON — GPS OFF &amp; cached-fallback receipts are flagged and audited.</span>
                  </div>
                  <p className="font-bold text-stone-800 dark:text-stone-100">
                    Update receipt with this last saved location?
                  </p>
                  <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
                    <button
                      type="button"
                      onClick={() => finishPrompt(false)}
                      className="px-3.5 py-2 rounded-xl border border-stone-300 dark:border-emerald-800 bg-white dark:bg-[#163020] text-stone-700 dark:text-stone-200 font-bold hover:bg-stone-100 dark:hover:bg-emerald-950/60 cursor-pointer"
                    >
                      No, Retry Outside
                    </button>
                    <button
                      type="button"
                      onClick={() => finishPrompt(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-black shadow-sm cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Yes, Use Saved Location</span>
                    </button>
                  </div>
                </>
              )}

              {p.kind === 'error' && (
                <>
                  <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-rose-800 dark:text-rose-200 font-semibold leading-relaxed">
                    {p.message}
                  </div>
                  <div className="rounded-xl bg-stone-50 dark:bg-[#0c1b12] border border-stone-200 dark:border-emerald-900/60 p-3 space-y-1 text-[11px] text-stone-600 dark:text-stone-300">
                    <p className="font-bold text-stone-800 dark:text-stone-100">Quick Fix:</p>
                    {p.code === 1 ? (
                      <p>Tap the lock / settings icon next to the website address bar, set Location to Allow, then retry.</p>
                    ) : p.code === 2 ? (
                      <p>Turn ON Location / GPS from your phone Quick Settings panel, then tap again.</p>
                    ) : (
                      <p>Move near an open doorway or window for a clearer sky view, or check mobile Location is ON.</p>
                    )}
                  </div>
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      onClick={() => finishPrompt(false)}
                      className="px-4 py-2 rounded-xl bg-[#164b29] hover:bg-emerald-700 text-white font-black cursor-pointer"
                    >
                      OK, Got It
                    </button>
                  </div>
                </>
              )}

              {p.kind === 'open-maps' && (
                <>
                  <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 p-3.5 space-y-1.5">
                    <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200 font-black">
                      <MapPin className="w-4 h-4 shrink-0" />
                      <span>{p.customerName}</span>
                    </div>
                    <p className="font-mono text-[11px] text-emerald-800 dark:text-emerald-300">
                      {p.location.lat.toFixed(6)}, {p.location.lng.toFixed(6)}
                    </p>
                  </div>
                  <p className="font-semibold text-stone-700 dark:text-stone-300">
                    Open this customer location in Google Maps in a new tab?
                  </p>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => finishPrompt(false)}
                      className="px-3.5 py-2 rounded-xl border border-stone-300 dark:border-emerald-800 bg-white dark:bg-[#163020] text-stone-700 dark:text-stone-200 font-bold hover:bg-stone-100 dark:hover:bg-emerald-950/60 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => finishPrompt(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black shadow-sm cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Yes, Open Maps</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
