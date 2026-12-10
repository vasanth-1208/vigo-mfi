import React from 'react';
import { Gauge } from 'lucide-react';
import { useBranch } from '../context/appContexts';
import { KmFuelLedgerPanel } from '../components/KmFuelLedgerPanel';

export const KmTracker: React.FC = () => {
  const { selectedBranch } = useBranch();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-stone-900 dark:text-white tracking-tight flex items-center gap-2">
            <Gauge className="w-6 h-6 text-[#1f6337] dark:text-[#ecc26a]" />
            <span>KM Meter &amp; Fuel Allowance Tracker</span>
          </h2>
          <p className="text-xs text-stone-500 dark:text-stone-400 font-medium mt-0.5">
            Daily field travel trip log &amp; fuel reimbursement ledger for{' '}
            <strong className="text-[#1f6337] dark:text-[#ecc26a]">{selectedBranch?.name || 'All Branches'}</strong>
          </p>
        </div>
      </div>

      <KmFuelLedgerPanel />
    </div>
  );
};
