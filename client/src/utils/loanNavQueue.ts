export type NavEntityKey = 'loan' | 'customer' | 'group';

export interface LoanNavItem {
  _id: string;
  loanNumber: string;
  customerName: string;
}

export interface LoanNavContext {
  items: LoanNavItem[];
  page: number;
  totalPages: number;
  total: number;
  queryParams: Record<string, any> | null;
  returnFilters?: Record<string, any> | null;
}

const storageKeyFor = (entity: NavEntityKey): string =>
  entity === 'loan' ? 'mfi_loan_nav_context' : `mfi_${entity}_nav_context`;

export function toLoanNavItems(loans: any[]): LoanNavItem[] {
  return (loans || [])
    .filter((l: any) => l && l._id)
    .map((l: any) => ({
      _id: String(l._id),
      loanNumber: String(l.loanNumber || ''),
      customerName: String(l.customerId?.name || l.customerName || '')
    }));
}

export function toCustomerNavItems(customers: any[]): LoanNavItem[] {
  return (customers || [])
    .filter((c: any) => c && c._id)
    .map((c: any) => ({
      _id: String(c._id),
      loanNumber: String(c.customerId || ''),
      customerName: String(c.name || '')
    }));
}

export function toGroupNavItems(groups: any[]): LoanNavItem[] {
  return (groups || [])
    .filter((g: any) => g && g._id)
    .map((g: any) => ({
      _id: String(g._id),
      loanNumber: g.groupCode !== undefined && g.groupCode !== null ? `GRP-${g.groupCode}` : '',
      customerName: String(g.name || '')
    }));
}

export function saveEntityNavContext(entity: NavEntityKey, ctx: LoanNavContext): void {
  try {
    sessionStorage.setItem(storageKeyFor(entity), JSON.stringify(ctx));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadEntityNavContext(entity: NavEntityKey, routeState?: any): LoanNavContext | null {
  const fromState =
    routeState?.navContext ||
    (entity === 'loan' ? routeState?.loanNavContext : undefined);
  if (fromState && Array.isArray(fromState.items)) return fromState;
  try {
    const raw = sessionStorage.getItem(storageKeyFor(entity));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && Array.isArray(parsed.items) ? parsed : null;
  } catch {
    return null;
  }
}

export function getRestoredNavFilters(entity: NavEntityKey, routeState?: any): Record<string, any> | null {
  if (!routeState?.restoreNavFilters) return null;
  const ctx = loadEntityNavContext(entity);
  return ctx?.returnFilters || null;
}

export const saveLoanNavContext = (ctx: LoanNavContext) => saveEntityNavContext('loan', ctx);
export const loadLoanNavContext = (routeState?: any) => loadEntityNavContext('loan', routeState);
