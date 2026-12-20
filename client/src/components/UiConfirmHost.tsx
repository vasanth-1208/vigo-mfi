import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  HelpCircle,
  Info,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import {
  UiConfirmTone,
  UiDialogRequest,
  UiDialogResult,
  setUiDialogHandler
} from '../utils/uiConfirm';

interface PendingDialog {
  request: UiDialogRequest;
  resolve: (result: UiDialogResult) => void;
}

const TONE_STYLES: Record<
  UiConfirmTone,
  {
    header: string;
    iconBox: string;
    detailBox: string;
    confirmBtn: string;
    accentRing: string;
  }
> = {
  danger: {
    header: 'bg-rose-50 dark:bg-rose-950/45 border-rose-200 dark:border-rose-900/60',
    iconBox: 'bg-rose-100 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-700',
    detailBox: 'bg-rose-50/80 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/70 text-rose-900 dark:text-rose-200',
    confirmBtn: 'bg-rose-600 hover:bg-rose-500 text-white shadow-sm',
    accentRing: 'focus:border-rose-500'
  },
  warning: {
    header: 'bg-amber-50 dark:bg-amber-950/45 border-amber-200 dark:border-amber-900/60',
    iconBox: 'bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700',
    detailBox: 'bg-amber-50/80 dark:bg-amber-950/35 border-amber-200 dark:border-amber-800/70 text-amber-950 dark:text-amber-200',
    confirmBtn: 'bg-amber-600 hover:bg-amber-500 text-white shadow-sm',
    accentRing: 'focus:border-amber-500'
  },
  success: {
    header: 'bg-emerald-50 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-900/60',
    iconBox: 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700',
    detailBox: 'bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200',
    confirmBtn: 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm',
    accentRing: 'focus:border-emerald-500'
  },
  info: {
    header: 'bg-sky-50 dark:bg-sky-950/45 border-sky-200 dark:border-sky-900/60',
    iconBox: 'bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-700',
    detailBox: 'bg-sky-50/80 dark:bg-sky-950/35 border-sky-200 dark:border-sky-800/70 text-sky-900 dark:text-sky-200',
    confirmBtn: 'bg-sky-600 hover:bg-sky-500 text-white shadow-sm',
    accentRing: 'focus:border-sky-500'
  }
};

export const UiConfirmHost: React.FC = () => {
  const [active, setActive] = useState<PendingDialog | null>(null);
  const [inputValue, setInputValue] = useState('');
  const queueRef = useRef<PendingDialog[]>([]);
  const activeRef = useRef<PendingDialog | null>(null);

  const openNext = () => {
    if (activeRef.current || queueRef.current.length === 0) return;
    const next = queueRef.current.shift() || null;
    activeRef.current = next;
    setInputValue(next?.request.kind === 'prompt' ? (next.request.defaultValue ?? '') : '');
    setActive(next);
  };

  useEffect(() => {
    const queue = queueRef.current;
    setUiDialogHandler((request) => {
      return new Promise<UiDialogResult>((resolve) => {
        queue.push({ request, resolve });
        if (!activeRef.current) {
          const next = queue.shift() || null;
          activeRef.current = next;
          setInputValue(next?.request.kind === 'prompt' ? (next.request.defaultValue ?? '') : '');
          setActive(next);
        }
      });
    });

    return () => {
      setUiDialogHandler(null);
      if (activeRef.current) {
        const curReq = activeRef.current.request;
        activeRef.current.resolve(
          curReq.kind === 'prompt'
            ? { kind: 'prompt', value: null }
            : curReq.kind === 'alert'
              ? { kind: 'alert' }
              : { kind: 'confirm', accepted: false }
        );
        activeRef.current = null;
      }
      while (queue.length > 0) {
        const item = queue.shift();
        if (!item) continue;
        item.resolve(
          item.request.kind === 'prompt'
            ? { kind: 'prompt', value: null }
            : item.request.kind === 'alert'
              ? { kind: 'alert' }
              : { kind: 'confirm', accepted: false }
        );
      }
    };
  }, []);

  const closeDialog = (accepted: boolean) => {
    const current = activeRef.current;
    if (!current) return;
    activeRef.current = null;
    setActive(null);
    if (current.request.kind === 'prompt') {
      current.resolve({ kind: 'prompt', value: accepted ? inputValue : null });
    } else if (current.request.kind === 'alert') {
      current.resolve({ kind: 'alert' });
    } else {
      current.resolve({ kind: 'confirm', accepted });
    }
    openNext();
  };

  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        const current = activeRef.current;
        if (!current) return;
        activeRef.current = null;
        setActive(null);
        if (current.request.kind === 'prompt') {
          current.resolve({ kind: 'prompt', value: null });
        } else if (current.request.kind === 'alert') {
          current.resolve({ kind: 'alert' });
        } else {
          current.resolve({ kind: 'confirm', accepted: false });
        }
        if (queueRef.current.length > 0) {
          const next = queueRef.current.shift() || null;
          activeRef.current = next;
          setInputValue(next?.request.kind === 'prompt' ? (next.request.defaultValue ?? '') : '');
          setActive(next);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [active]);

  if (!active) return null;

  const req = active.request;
  const tone: UiConfirmTone = req.tone || 'warning';
  const style = TONE_STYLES[tone];
  const isPrompt = req.kind === 'prompt';
  const isAlert = req.kind === 'alert';
  const promptInputDisabled =
    isPrompt && req.required && !inputValue.trim();

  const renderIcon = () => {
    if (isPrompt && req.inputType === 'date') return <Calendar className="w-4 h-4" />;
    if (isAlert && tone === 'danger') return <XCircle className="w-4 h-4" />;
    if (isAlert && tone === 'info') return <Info className="w-4 h-4" />;
    if (tone === 'danger') return <Trash2 className="w-4 h-4" />;
    if (tone === 'success') return <CheckCircle2 className="w-4 h-4" />;
    if (tone === 'warning') return <AlertTriangle className="w-4 h-4" />;
    return <HelpCircle className="w-4 h-4" />;
  };

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeDialog(false);
      }}
    >
      <div className="bg-[#fffdfa] dark:bg-[#11241a] border border-[#cde0d3] dark:border-emerald-900/70 rounded-2xl shadow-2xl max-w-md w-full overflow-hidden">
        {/* Colored Card Header */}
        <div className={`px-5 py-3.5 border-b flex items-center justify-between gap-3 ${style.header}`}>
          <div className="flex items-center gap-2.5 min-w-0">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${style.iconBox}`}>
              {renderIcon()}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-stone-900 dark:text-stone-50 truncate">
                {req.title}
              </h3>
              {req.subtitle && (
                <p className="text-[11px] font-semibold text-stone-600 dark:text-stone-300 truncate">
                  {req.subtitle}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => closeDialog(false)}
            className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-stone-500 dark:text-stone-400 cursor-pointer shrink-0"
            aria-label="Close confirmation dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (promptInputDisabled) return;
            closeDialog(true);
          }}
          className="p-5 space-y-4 text-xs text-stone-700 dark:text-stone-200"
        >
          <p className="leading-relaxed whitespace-pre-line font-medium text-stone-800 dark:text-stone-100">
            {req.message}
          </p>

          {req.details && (
            <div className={`rounded-xl border p-3 text-[11px] font-semibold leading-relaxed whitespace-pre-line ${style.detailBox}`}>
              {req.details}
            </div>
          )}

          {req.kind === 'prompt' && (
            <div className="space-y-1.5">
              <label className="block text-[11px] font-black text-stone-800 dark:text-stone-200">
                {req.inputLabel}
              </label>
              {req.inputType === 'textarea' ? (
                <textarea
                  autoFocus
                  rows={3}
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  placeholder={req.placeholder || ''}
                  className={`w-full px-3 py-2 bg-white dark:bg-[#0b1912] border border-[#cde0d3] dark:border-emerald-900 rounded-xl text-xs font-medium text-stone-900 dark:text-stone-100 focus:outline-none ${style.accentRing}`}
                />
              ) : (
                <input
                  autoFocus
                  type={req.inputType || 'text'}
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  placeholder={req.placeholder || ''}
                  className={`w-full px-3 py-2 bg-white dark:bg-[#0b1912] border border-[#cde0d3] dark:border-emerald-900 rounded-xl text-xs font-bold text-stone-900 dark:text-stone-100 focus:outline-none ${style.accentRing}`}
                />
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
            {!isAlert && (
              <button
                type="button"
                onClick={() => closeDialog(false)}
                className="px-4 py-2 rounded-xl border border-stone-300 dark:border-emerald-900 bg-white dark:bg-[#173122] text-stone-700 dark:text-stone-200 font-bold hover:bg-stone-100 dark:hover:bg-emerald-950 cursor-pointer transition"
              >
                {req.cancelLabel || 'Cancel'}
              </button>
            )}
            <button
              type="submit"
              autoFocus={isAlert}
              disabled={Boolean(promptInputDisabled)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-black cursor-pointer transition disabled:opacity-50 ${style.confirmBtn}`}
            >
              {renderIcon()}
              <span>
                {isAlert
                  ? (req.okLabel || 'OK')
                  : (req.confirmLabel || (tone === 'danger' ? 'Yes, Delete' : 'Confirm'))}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
