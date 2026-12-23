import React, { useRef, useState, useCallback } from 'react';
import { Outlet } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { Navbar } from './Navbar';
import { MobileBottomNav } from './MobileBottomNav';
import { useBranch, useAuth } from '../context/appContexts';
import { withForceRefresh } from '../services/api';
import { syncOfflineOutbox } from '../utils/offlineSync';

export const Layout: React.FC = () => {
  const queryClient = useQueryClient();
  const { user, refreshUser } = useAuth();
  const { selectedBranchId, refreshBranches } = useBranch();
  const mainRef = useRef<HTMLElement | null>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const touchStartY = useRef<number | null>(null);
  const touchStartX = useRef<number | null>(null);
  const isPulling = useRef(false);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      if (navigator.onLine && user?.role === 'COLLECTION_STAFF') {
        await syncOfflineOutbox(queryClient, {
          userId: String(user._id || user.id || ''),
          branchId: selectedBranchId || String(user.branchId || '')
        });
      }
      // Invalidate all queries while bypassing short server TTL caches so active screens reload live data
      await withForceRefresh(async () => {
        await Promise.all([
          Promise.resolve(refreshUser()),
          Promise.resolve(refreshBranches()),
          queryClient.invalidateQueries()
        ]);
      });

      // Check for PWA service worker updates
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.update();
        }
      }
    } catch (err) {
      console.warn('Pull-to-refresh notice:', err);
    } finally {
      setTimeout(() => {
        setIsRefreshing(false);
        setPullDistance(0);
      }, 500);
    }
  }, [queryClient, refreshBranches, refreshUser, selectedBranchId, user]);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!mainRef.current || isRefreshing) return;
    // Only engage pull-down if user is at the top of the container
    if (mainRef.current.scrollTop <= 2) {
      touchStartY.current = e.touches[0].clientY;
      touchStartX.current = e.touches[0].clientX;
      isPulling.current = true;
    } else {
      isPulling.current = false;
      touchStartY.current = null;
      touchStartX.current = null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isPulling.current || touchStartY.current === null || touchStartX.current === null || isRefreshing) return;
    const currentY = e.touches[0].clientY;
    const currentX = e.touches[0].clientX;
    const diff = currentY - touchStartY.current;
    const deltaX = currentX - touchStartX.current;

    if (diff > 14 && Math.abs(diff) > Math.abs(deltaX) * 1.2 && mainRef.current && mainRef.current.scrollTop <= 2) {
      // Natural rubber-band resistance after deadzone to prevent accidental top-bar shifts
      const effectiveDiff = diff - 14;
      const dist = Math.min(Math.pow(effectiveDiff, 0.85) * 1.5, 80);
      setPullDistance(dist);
    } else {
      setPullDistance(0);
    }
  };

  const handleTouchEnd = () => {
    if (!isPulling.current) return;
    isPulling.current = false;
    touchStartY.current = null;
    touchStartX.current = null;

    if (pullDistance >= 55 && !isRefreshing) {
      handleRefresh();
    } else {
      setPullDistance(0);
    }
  };

  return (
    <div className="print-layout-shell fixed inset-0 md:static flex md:h-[100dvh] w-full bg-[#f6faf7] dark:bg-[#0b1710] text-[#102418] dark:text-emerald-50 overflow-hidden font-sans transition-colors duration-200">
      <Sidebar />
      <div className="print-layout-content flex-1 flex flex-col min-w-0 overflow-hidden relative">
        <Navbar />
        <main
          ref={mainRef}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          className="print-layout-main flex-1 overflow-y-auto overflow-x-hidden p-2 sm:p-4 md:p-6 pb-4 md:pb-6 relative overscroll-y-contain"
        >
          {/* Pull-to-refresh drop-down indicator */}
          {(pullDistance > 0 || isRefreshing) && (
            <div
              className="flex items-center justify-center transition-all duration-150 overflow-hidden"
              style={{ height: isRefreshing ? 48 : pullDistance }}
            >
              <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white dark:bg-[#112419] text-[#164b29] dark:text-[#ecc26a] border border-[#cde0d3] dark:border-emerald-700/60 shadow-lg text-xs font-bold animate-in fade-in zoom-in-95">
                <RefreshCw
                  className={`w-3.5 h-3.5 text-[#1f6337] dark:text-[#ecc26a] ${isRefreshing ? 'animate-spin' : ''}`}
                  style={{
                    transform: isRefreshing ? undefined : `rotate(${pullDistance * 4}deg)`
                  }}
                />
                <span className="text-[#102418] dark:text-emerald-50">
                  {isRefreshing
                    ? 'Refreshing data...'
                    : pullDistance >= 55
                    ? 'Release to refresh'
                    : 'Pull down to refresh'}
                </span>
              </div>
            </div>
          )}

          <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6 print:max-w-none print:space-y-0">
            <Outlet />
          </div>
        </main>
        <MobileBottomNav />
      </div>
    </div>
  );
};
