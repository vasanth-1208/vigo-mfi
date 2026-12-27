import React, { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  ShieldCheck,
  Terminal,
  X
} from 'lucide-react';
import { api } from '../services/api';
import { uiAlert } from '../utils/uiConfirm';

export interface DbBackupTarget {
  scope: 'ALL' | 'BRANCH';
  branchId?: string;
  branchName?: string;
  branchCode?: string;
}

interface DbBackupModalProps {
  target: DbBackupTarget | null;
  onClose: () => void;
}

export const DbBackupModal: React.FC<DbBackupModalProps> = ({ target, onClose }) => {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [isDownloading, setIsDownloading] = useState(false);
  const [isLoadingCmd, setIsLoadingCmd] = useState(false);
  const [cmdInfo, setCmdInfo] = useState<{
    command: string;
    fileName?: string;
    expiresInMinutes?: number;
    note?: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setPassword('');
    setShowPassword(false);
    setErrorMsg('');
    setCmdInfo(null);
    setCopied(false);
  }, [target]);

  if (!target) return null;

  const isBranch = target.scope === 'BRANCH';
  const scopeTitle = isBranch
    ? `Branch Backup — ${target.branchName || ''} (${target.branchCode || ''})`
    : 'Full Multi-Database Backup (All Branches + Shared)';
  const isBusy = isDownloading || isLoadingCmd;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setErrorMsg('Please enter your Main Admin password.');
      return;
    }
    setErrorMsg('');
    setIsDownloading(true);
    try {
      const { blob, fileName, totalDocs } = await api.downloadDatabaseBackup({
        scope: target.scope,
        ...(isBranch && target.branchId ? { branchId: target.branchId } : {}),
        password
      });

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);

      queryClient.invalidateQueries({ queryKey: ['backupStatus'] });
      queryClient.invalidateQueries({ queryKey: ['securityLogs'] });
      setPassword('');
      onClose();

      const sizeMb = (blob.size / (1024 * 1024)).toFixed(2);
      uiAlert(
        `Database backup downloaded cleanly: ${fileName}${
          typeof totalDocs === 'number' ? ` (${totalDocs.toLocaleString('en-IN')} documents, ${sizeMb} MB)` : ''
        }.`
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to generate database backup.');
    } finally {
      setIsDownloading(false);
    }
  };

  const handleGenerateCommand = async () => {
    if (!password) {
      setErrorMsg('Please enter your Main Admin password to unlock the CLI backup command.');
      return;
    }
    setErrorMsg('');
    setIsLoadingCmd(true);
    try {
      const res = await api.getDatabaseBackupCommand({
        scope: target.scope,
        ...(isBranch && target.branchId ? { branchId: target.branchId } : {}),
        password
      });
      setCmdInfo({
        command: res.command,
        fileName: res.fileName,
        expiresInMinutes: res.expiresInMinutes,
        note: res.note
      });
      setCopied(false);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to authorize CLI backup command.');
    } finally {
      setIsLoadingCmd(false);
    }
  };

  const handleCopyCommand = async () => {
    if (!cmdInfo?.command) return;
    try {
      await navigator.clipboard.writeText(cmdInfo.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setErrorMsg('Clipboard access blocked. Please select and copy the command manually.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 dark:bg-black/75 p-4">
      <div className="bg-white dark:bg-[#112419] rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-[#cde0d3] dark:border-[#244733] max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-[#cde0d3] dark:border-[#244733] pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/70 border border-emerald-300 dark:border-emerald-700/60 flex items-center justify-center shrink-0">
              <Database className="w-4 h-4 text-emerald-800 dark:text-emerald-300" />
            </div>
            <div>
              <h3 className="text-base font-black text-stone-900 dark:text-stone-100">Authorize Database Backup</h3>
              <p className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">{scopeTitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="p-1 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer disabled:opacity-40"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3 rounded-xl bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-[11px] text-stone-700 dark:text-stone-300 space-y-1.5">
          <div className="flex items-center gap-1.5 font-bold text-stone-900 dark:text-emerald-200">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>Complete Lossless ZIP Export + Credential Protection</span>
          </div>
          <p>
            Includes <span className="font-mono font-bold">_manifest.json</span> and every collection across{' '}
            {isBranch ? 'this branch (Primary or Dedicated DB)' : 'shared collections and all branch databases'}.
          </p>
          <p className="text-stone-500 dark:text-stone-400">
            Password hashes, active session tokens, and encrypted MongoDB URIs are automatically stripped before download.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3 text-xs">
          <div>
            <label className="block font-bold text-stone-700 dark:text-stone-300 mb-1 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
              <span>Confirm Main Admin Password *</span>
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                autoFocus
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password to download ZIP or get CLI command"
                className="w-full px-3 py-2 pr-9 bg-[#f9fcfa] dark:bg-[#09150e] border border-[#cde0d3] dark:border-[#244733] text-stone-900 dark:text-stone-100 rounded-xl font-medium focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-pointer"
                tabIndex={-1}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 font-semibold flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {cmdInfo && (
            <div className="p-3 rounded-xl bg-[#07110b] text-emerald-100 border border-emerald-700/60 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5" />
                  <span>
                    Terminal Command (Any PC • Live Website • {cmdInfo.expiresInMinutes || 5}-Min Link)
                  </span>
                </span>
                <button
                  type="button"
                  onClick={handleCopyCommand}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copied ? 'Copied!' : 'Copy'}</span>
                </button>
              </div>
              <pre className="p-2.5 rounded-lg bg-black/50 border border-emerald-900/60 text-[11px] font-mono text-emerald-300 overflow-x-auto whitespace-pre-wrap break-all select-all">
                {cmdInfo.command}
              </pre>
              <p className="text-[10px] text-stone-400">
                Paste in PowerShell, Command Prompt, or Terminal on any PC — prints the full saved path of{' '}
                <span className="font-mono text-stone-200">{cmdInfo.fileName || 'backup.zip'}</span> automatically (no local code or `.env` needed).
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#cde0d3] dark:border-[#244733]">
            <button
              type="button"
              onClick={onClose}
              disabled={isBusy}
              className="px-3.5 py-2 rounded-xl border border-[#cde0d3] dark:border-[#244733] font-bold text-stone-600 dark:text-stone-300 hover:bg-[#edf5ef] dark:hover:bg-[#173122] transition cursor-pointer disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleGenerateCommand}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-400 dark:border-emerald-700/70 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-900 dark:text-emerald-200 font-bold transition cursor-pointer disabled:opacity-60"
              title="Verify password and generate a 5-minute terminal download command usable on any PC"
            >
              {isLoadingCmd ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Terminal className="w-3.5 h-3.5" />}
              <span>{isLoadingCmd ? 'Checking...' : 'Copy CLI Command'}</span>
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-60"
            >
              {isDownloading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Preparing ZIP...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Backup ZIP</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
