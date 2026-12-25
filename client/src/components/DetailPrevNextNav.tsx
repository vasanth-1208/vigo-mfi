import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  LoanNavContext,
  LoanNavItem,
  NavEntityKey,
  loadEntityNavContext,
  saveEntityNavContext
} from '../utils/loanNavQueue';
import { formatShortCustomerId, formatShortLoanNumber } from '../utils/loanNumber';
import { uiAlert } from '../utils/uiConfirm';

interface DetailPrevNextNavProps {
  entityKey: NavEntityKey;
  currentId: string | undefined;
  basePath: string;
  fetchPage?: (
    queryParams: Record<string, any>,
    page: number
  ) => Promise<{ items: LoanNavItem[]; totalPages?: number; total?: number }>;
}

const formatItemCode = (entityKey: NavEntityKey, code: string): string => {
  if (!code) return '';
  if (entityKey === 'loan') return formatShortLoanNumber(code);
  if (entityKey === 'customer') return formatShortCustomerId(code);
  return code;
};

export const DetailPrevNextNav: React.FC<DetailPrevNextNavProps> = ({
  entityKey,
  currentId,
  basePath,
  fetchPage
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [navCtx, setNavCtx] = useState<LoanNavContext | null>(() =>
    loadEntityNavContext(entityKey, location.state)
  );
  const [switchingDir, setSwitchingDir] = useState<'prev' | 'next' | null>(null);

  useEffect(() => {
    setNavCtx(loadEntityNavContext(entityKey, location.state));
  }, [entityKey, currentId, location.state]);

  const currentIndex = useMemo(() => {
    if (!navCtx || !currentId) return -1;
    return navCtx.items.findIndex((x) => x._id === currentId);
  }, [navCtx, currentId]);

  if (!navCtx || currentIndex < 0) return null;

  const pageSize = Number(navCtx.queryParams?.limit) || navCtx.items.length || 0;
  const globalIndex = (Math.max(1, navCtx.page) - 1) * pageSize + currentIndex;
  const totalCount = Math.max(navCtx.total, navCtx.items.length);
  const prevItem = currentIndex > 0 ? navCtx.items[currentIndex - 1] : null;
  const nextItem = currentIndex < navCtx.items.length - 1 ? navCtx.items[currentIndex + 1] : null;
  const hasPrev = Boolean(prevItem) || (currentIndex === 0 && Boolean(navCtx.queryParams) && Boolean(fetchPage) && navCtx.page > 1);
  const hasNext = Boolean(nextItem) || (Boolean(navCtx.queryParams) && Boolean(fetchPage) && navCtx.page < navCtx.totalPages);

  const handleSwitch = async (dir: 'prev' | 'next') => {
    if (switchingDir) return;
    const directTarget = dir === 'next' ? nextItem : prevItem;
    if (directTarget) {
      saveEntityNavContext(entityKey, navCtx);
      navigate(`${basePath}/${directTarget._id}`, { state: { navContext: navCtx } });
      return;
    }
    if (!navCtx.queryParams || !fetchPage) return;
    const targetPage = dir === 'next' ? navCtx.page + 1 : navCtx.page - 1;
    if (targetPage < 1 || targetPage > navCtx.totalPages) return;
    try {
      setSwitchingDir(dir);
      const res = await fetchPage(navCtx.queryParams, targetPage);
      const fetchedItems = res?.items || [];
      if (fetchedItems.length === 0) return;
      const updatedCtx: LoanNavContext = {
        ...navCtx,
        items: fetchedItems,
        page: targetPage,
        totalPages: Number(res.totalPages ?? navCtx.totalPages),
        total: Number(res.total ?? navCtx.total),
        returnFilters: navCtx.returnFilters
          ? { ...navCtx.returnFilters, page: targetPage, currentPage: targetPage }
          : navCtx.returnFilters
      };
      saveEntityNavContext(entityKey, updatedCtx);
      const target = dir === 'next' ? fetchedItems[0] : fetchedItems[fetchedItems.length - 1];
      navigate(`${basePath}/${target._id}`, { state: { navContext: updatedCtx } });
    } catch (err: any) {
      uiAlert(err?.message || `Failed to load ${dir === 'next' ? 'next' : 'previous'} record`);
    } finally {
      setSwitchingDir(null);
    }
  };

  return (
    <div className="inline-flex items-center gap-1 bg-white border border-slate-200 rounded-xl p-1 shadow-xs">
      <button
        type="button"
        disabled={!hasPrev || Boolean(switchingDir)}
        onClick={() => handleSwitch('prev')}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
        title={
          prevItem
            ? `Previous: ${[formatItemCode(entityKey, prevItem.loanNumber), prevItem.customerName].filter(Boolean).join(' — ')}`
            : 'Previous Page'
        }
      >
        <ChevronLeft className="w-3.5 h-3.5" />
        <span>{switchingDir === 'prev' ? 'Loading...' : 'Prev'}</span>
      </button>
      <span className="px-2 text-[11px] font-mono font-bold text-slate-500 select-none">
        {globalIndex + 1} / {totalCount}
      </span>
      <button
        type="button"
        disabled={!hasNext || Boolean(switchingDir)}
        onClick={() => handleSwitch('next')}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
        title={
          nextItem
            ? `Next: ${[formatItemCode(entityKey, nextItem.loanNumber), nextItem.customerName].filter(Boolean).join(' — ')}`
            : 'Next Page'
        }
      >
        <span>{switchingDir === 'next' ? 'Loading...' : 'Next'}</span>
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
