import React, { useState } from 'react';
import { SidebarContext } from './appContexts';

export const SidebarProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isCollapsed, setIsCollapsedState] = useState<boolean>(() => {
    try {
      return localStorage.getItem('vigo_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const [isMobileOpen, setIsMobileOpen] = useState<boolean>(false);

  const toggleMobile = () => setIsMobileOpen(prev => !prev);
  const closeMobile = () => setIsMobileOpen(false);

  const setIsCollapsed = (val: boolean) => {
    setIsCollapsedState(val);
    try {
      localStorage.setItem('vigo_sidebar_collapsed', val ? 'true' : 'false');
    } catch {
      // ignore
    }
  };

  const toggleSidebar = () => {
    setIsCollapsed(!isCollapsed);
  };

  return (
    <SidebarContext.Provider
      value={{
        isCollapsed,
        toggleSidebar,
        setIsCollapsed,
        isMobileOpen,
        toggleMobile,
        closeMobile,
        setIsMobileOpen
      }}
    >
      {children}
    </SidebarContext.Provider>
  );
};

