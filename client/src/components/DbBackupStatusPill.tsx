import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, Database } from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/appContexts';

interface DbBackupStatusPillProps {
  onClick?: () => void;
  compact?: boolean;
}

export const DbBackupStatusPill: React.FC<DbBackupStatusPillProps> = ({ onClick, compact = false }) => {
  const { user } = useAuth();
  const isMainAdmin = user?.role === 'MAIN_ADMIN';

  const { data } = useQuery({
    queryKey: ['backupStatus'],
    queryFn: () => api.getBackupStatus(),
    enabled: isMainAdmin,
    staleTime: 5 * 60 * 1000
  });

  if (!isMainAdmin || !data?.status) return null;

  const st = data.status;
  const lastDateStr = st.lastBackupAt
    ? new Date(st.lastBackupAt).toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: compact ? undefined : 'numeric'
      })
    : null;

  const label = !lastDateStr
    ? 'No DB Backup Yet'
    : st.isOverdue
      ? `Backup Overdue (${st.daysSinceBackup}d • Last: ${lastDateStr})`
      : `Last Backup: ${lastDateStr}`;

  const title = !lastDateStr
    ? 'No database backup recorded yet. Recommended every 3 days.'
    : `Last ${st.lastBackupScope === 'BRANCH' ? `branch (${st.lastBackupBranchCode})` : 'full'} backup by ${st.lastBackupBy || 'Main Admin'} on ${new Date(
        st.lastBackupAt
      ).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}${st.isOverdue ? ' — overdue (> 3 days)' : ''}`;

  const className = st.isOverdue
    ? 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-[11px] font-extrabold bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700/60 text-amber-900 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 transition cursor-pointer'
    : 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 transition cursor-pointer';

  const content = (
    <>
      {st.isOverdue ? <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> : <Database className="w-3.5 h-3.5 shrink-0" />}
      <span>{label}</span>
    </>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} title={title} data-html2canvas-ignore="true" className={className}>
        {content}
      </button>
    );
  }

  return (
    <Link to="/branches" title={title} data-html2canvas-ignore="true" className={className}>
      {content}
    </Link>
  );
};
