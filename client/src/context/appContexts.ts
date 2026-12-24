import { createContext, useContext } from 'react';
import { Branch, User } from '../types';

export interface AuthContextType {
  user: User | null;
  token: string | null;
  loading: boolean;
  isOnline: boolean;
  isOfflineSession: boolean;
  login: (token: string, user: User, isPwaClient?: boolean, offlineUnlock?: boolean) => void;
  logout: (reason?: 'LOGOUT' | 'AUTO_LOGOUT') => void;
  refreshUser: () => Promise<void>;
  updateUserLocally: (fields: Partial<User>) => void;
  isAdmin: boolean;
  isBranchAdmin: boolean;
  isManager: boolean;
  isStaff: boolean;
  isPwaApp: boolean;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
};

export interface BranchContextType {
  branches: Branch[];
  accessibleBranches: Branch[];
  selectedBranchId: string;
  setSelectedBranchId: (id: string) => void;
  selectedBranch: Branch | null;
  refreshBranches: () => void;
  canSwitchBranch: boolean;
  canViewConsolidated: boolean;
  isReadOnlyBranch: boolean;
}

export const BranchContext = createContext<BranchContextType | undefined>(undefined);

export const useBranch = () => {
  const ctx = useContext(BranchContext);
  if (!ctx) throw new Error('useBranch must be used within a BranchProvider');
  return ctx;
};

export type Theme = 'light' | 'dark';

export interface ThemeContextType {
  theme: Theme;
  isDark: boolean;
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
}

export const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const useTheme = (): ThemeContextType => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};

export interface SidebarContextType {
  isCollapsed: boolean;
  toggleSidebar: () => void;
  setIsCollapsed: (val: boolean) => void;
  isMobileOpen: boolean;
  toggleMobile: () => void;
  closeMobile: () => void;
  setIsMobileOpen: (val: boolean) => void;
}

export const SidebarContext = createContext<SidebarContextType | undefined>(undefined);

export const useSidebar = (): SidebarContextType => {
  const context = useContext(SidebarContext);
  if (!context) {
    throw new Error('useSidebar must be used within a SidebarProvider');
  }
  return context;
};

export interface PwaContextType {
  isInstallable: boolean;
  isInstalled: boolean;
  installApp: () => Promise<void>;
}

export const PwaContext = createContext<PwaContextType>({
  isInstallable: false,
  isInstalled: false,
  installApp: async () => {}
});

export const usePwa = () => useContext(PwaContext);
