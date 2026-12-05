import React, { useMemo } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard,
  Coins,
  HandCoins,
  Users,
  Menu,
  FolderTree,
  ClipboardList,
  BookOpen,
  TrendingDown,
  ArrowLeftRight,
  BarChart3,
  Clock,
  AlertCircle,
  AlertTriangle,
  Sliders,
  Database,
  Building2,
  UserCheck
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useBranch } from '../context/BranchContext';
import { useSidebar } from '../context/SidebarContext';
import { hasPageAccess } from '../utils/permissions';

interface NavItemConfig {
  key: string;
  path: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const ALL_NAV_ITEMS: Record<string, NavItemConfig> = {
  dashboard: { key: 'dashboard', path: '/', label: 'Dashboard', icon: LayoutDashboard },
  collections: { key: 'collections', path: '/collections', label: 'Collections', icon: Coins },
  groups: { key: 'groups', path: '/groups', label: 'Routes', icon: FolderTree },
  enquiries: { key: 'enquiries', path: '/enquiries', label: 'Loan Enquiry', icon: ClipboardList },
  loans: { key: 'loans', path: '/loans', label: 'Loans', icon: HandCoins },
  customers: { key: 'customers', path: '/customers', label: 'Customers', icon: Users },
  cashbook: { key: 'cashbook', path: '/cashbook', label: 'Cashbook', icon: BookOpen },
  expenses: { key: 'expenses', path: '/expenses', label: 'Expenses', icon: TrendingDown },
  transfers: { key: 'transfers', path: '/transfers', label: 'Transfers', icon: ArrowLeftRight },
  reports: { key: 'reports', path: '/reports', label: 'Reports', icon: BarChart3 },
  pending: { key: 'pending', path: '/pending', label: 'Pending', icon: Clock },
  overdue: { key: 'overdue', path: '/overdue', label: 'Overdue', icon: AlertCircle },
  'bad-debts': { key: 'bad-debts', path: '/bad-debts', label: 'Bad Debts', icon: AlertTriangle },
  'loan-tiers': { key: 'loan-tiers', path: '/loan-tiers', label: 'Loan Tiers', icon: Sliders },
  'master-data': { key: 'master-data', path: '/master-data', label: 'Master Data', icon: Database },
  logs: { key: 'logs', path: '/logs', label: 'Audit Logs', icon: ClipboardList },
  branches: { key: 'branches', path: '/branches', label: 'Branches', icon: Building2 },
  staff: { key: 'staff', path: '/staff', label: 'Staff', icon: UserCheck }
};

const STAFF_PRIORITY = ['collections', 'groups', 'enquiries', 'loans', 'customers', 'cashbook', 'expenses'];
const MANAGER_ADMIN_PRIORITY = [
  'dashboard',
  'collections',
  'loans',
  'customers',
  'groups',
  'enquiries',
  'cashbook',
  'expenses',
  'transfers',
  'reports',
  'pending',
  'overdue',
  'bad-debts',
  'loan-tiers',
  'master-data',
  'branches',
  'staff'
];

export const MobileBottomNav: React.FC = () => {
  const { user } = useAuth();
  const { selectedBranchId } = useBranch();
  const { toggleMobile } = useSidebar();
  const location = useLocation();

  const isStaff = user?.role === 'COLLECTION_STAFF';
  const priorityOrder = isStaff ? STAFF_PRIORITY : MANAGER_ADMIN_PRIORITY;

  const visibleItems = useMemo(() => {
    // 1. Filter all items the user is permitted to view for the selected branch
    const allowedKeys = priorityOrder.filter((key) => hasPageAccess(user, key, selectedBranchId));

    // Also include any other allowed item in ALL_NAV_ITEMS not explicitly in priorityOrder
    Object.keys(ALL_NAV_ITEMS).forEach((k) => {
      if (!allowedKeys.includes(k) && hasPageAccess(user, k, selectedBranchId)) {
        allowedKeys.push(k);
      }
    });

    // 2. Apply 4-page rule:
    // If <= 4 allowed pages: display all of them
    // If > 4 allowed pages: display the top 4 default primary showing pages for their role
    const finalKeys = allowedKeys.length <= 4 ? allowedKeys : allowedKeys.slice(0, 4);

    return finalKeys.map((k) => ALL_NAV_ITEMS[k]).filter(Boolean);
  }, [user, priorityOrder, selectedBranchId]);

  const baseTabClass =
    'flex flex-col items-center justify-center flex-1 min-w-0 py-1 px-1 rounded-xl text-[10px] font-bold transition select-none cursor-pointer';

  const getTabClass = (path: string) => {
    const isActive = location.pathname === path || (path !== '/' && location.pathname.startsWith(path));
    return `${baseTabClass} ${
      isActive
        ? 'bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] text-white font-bold shadow-md shadow-emerald-950/40 border border-[#ecc26a]/30'
        : 'text-emerald-100/75 hover:text-[#ecc26a] hover:bg-[#173122]'
    }`;
  };

  return (
    <nav
      aria-label="Mobile Navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0d1d14] text-emerald-100 border-t border-emerald-950/80 shadow-[0_-4px_24px_rgba(0,0,0,0.5)] px-2 py-1 flex items-center justify-around no-print pb-safe"
    >
      {visibleItems.map((item) => {
        const IconComponent = item.icon;
        return (
          <NavLink key={item.key} to={item.path} className={getTabClass(item.path)}>
            <IconComponent className="w-5 h-5 mb-0.5 shrink-0" />
            <span className="truncate max-w-full px-0.5 text-center font-bold">{item.label}</span>
          </NavLink>
        );
      })}

      {/* Slide-out Menu Drawer Button for all additional pages & actions */}
      <button
        type="button"
        onClick={toggleMobile}
        aria-label="Open full navigation menu"
        className={`${baseTabClass} text-emerald-100/75 hover:text-[#ecc26a] hover:bg-[#173122]`}
        title="Open Full Menu"
      >
        <Menu className="w-5 h-5 mb-0.5 shrink-0" />
        <span className="font-bold">Menu</span>
      </button>
    </nav>
  );
};


