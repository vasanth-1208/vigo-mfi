import { authStorage, isMobilePwa } from '../utils/authStorage';
import { clearQueryCacheStore } from '../utils/offlineDb';
import { getFreshLiveGps } from '../utils/location';

export class ApiError extends Error {
  status?: number;
  isNetworkError: boolean;

  constructor(message: string, status?: number, isNetworkError = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.isNetworkError = isNetworkError;
  }
}

export function isOfflineOrNetworkError(err: any): boolean {
  if (!err) return !navigator.onLine;
  if (err instanceof ApiError && err.isNetworkError) return true;
  if (!navigator.onLine) return true;
  const msg = String(err?.message || '').toLowerCase();
  return (
    err?.name === 'AbortError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('you are currently offline') ||
    msg.includes('server is starting up') ||
    msg.includes('cannot reach backend api') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504')
  );
}

// Live Render backend URL (overridable via VITE_API_URL in .env / Cloudflare Pages)
const RENDER_BACKEND_API = 'https://vigo-mfi-cf.onrender.com/api';

function getApiBase(): string {
  const envUrl = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');
  // If explicitly configured to a real backend URL, use it
  if (envUrl && !envUrl.includes('pages.dev') && envUrl !== '/api') {
    return envUrl.endsWith('/api') ? envUrl : `${envUrl}/api`;
  }
  // On Cloudflare Pages / custom domains, call Render directly while localhost uses Vite's /api proxy.
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    const isLocalHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host.endsWith('.local');
    if (!isLocalHost) {
      return RENDER_BACKEND_API;
    }
  }
  return '/api';
}

export const API_BASE = getApiBase();

function getAbsoluteApiBase(): string {
  if (API_BASE.startsWith('http://') || API_BASE.startsWith('https://')) {
    return API_BASE.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    const cleanPath = API_BASE.startsWith('/') ? API_BASE : `/${API_BASE}`;
    return `${window.location.origin}${cleanPath}`.replace(/\/+$/, '');
  }
  return RENDER_BACKEND_API.replace(/\/+$/, '');
}

// Pre-warm Render backend while unauthenticated users enter login credentials
if (
  typeof window !== 'undefined' &&
  typeof fetch === 'function' &&
  API_BASE.startsWith('http') &&
  navigator.onLine &&
  !authStorage.getToken()
) {
  fetch(`${API_BASE}/health`, { method: 'GET' }).catch(() => {});
}

let forceRefreshDepth = 0;

/**
 * Runs an async callback (e.g. top Refresh / pull-to-refresh) while signaling
 * the backend to bypass short-lived in-memory TTL caches and query live DB.
 */
export async function withForceRefresh<T>(fn: () => Promise<T>): Promise<T> {
  forceRefreshDepth++;
  try {
    return await fn();
  } finally {
    forceRefreshDepth = Math.max(0, forceRefreshDepth - 1);
  }
}

export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const token = authStorage.getToken();
  const selectedBranchId = localStorage.getItem('vigo_selected_branch') || '';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>)
  };

  if (forceRefreshDepth > 0) {
    headers['X-Force-Refresh'] = '1';
  }

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
    headers['X-Client-Type'] = isMobilePwa() ? 'PWA' : 'BROWSER';
    const freshGps = getFreshLiveGps(2 * 60 * 1000);
    if (freshGps) {
      const gpsTs = new Date(freshGps.capturedAt).getTime();
      headers['X-User-Location'] = `${freshGps.lat},${freshGps.lng},${freshGps.accuracy ?? ''},${gpsTs}`;
    }
  }

  if (selectedBranchId) {
    headers['X-Branch-Id'] = selectedBranchId;
  } else if (token) {
    const storedUser = authStorage.getUser();
    const isExplicitConsolidated = localStorage.getItem('vigo_branch_explicit') === 'true';
    if (storedUser?.role === 'MAIN_ADMIN' || isExplicitConsolidated) {
      headers['X-Branch-Id'] = 'ALL';
    }
  }

  const method = (options.method || 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? 3 : 1;
  let res!: Response;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      res = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers
      });
    } catch {
      if (attempt < maxAttempts && navigator.onLine) {
        await new Promise((r) => setTimeout(r, attempt * 2500));
        continue;
      }
      throw new ApiError(
        navigator.onLine
          ? 'Network connection interrupted. Working offline or retrying shortly.'
          : 'You are currently offline.',
        undefined,
        true
      );
    }

    if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < maxAttempts && navigator.onLine) {
      await new Promise((r) => setTimeout(r, attempt * 3000));
      continue;
    }
    break;
  }

  if (res.status === 401) {
    if (endpoint !== '/auth/login') {
      authStorage.clearAuth();
      try {
        localStorage.removeItem('vigo_selected_branch');
        localStorage.removeItem('vigo_branch_explicit');
        localStorage.removeItem('vigo_cached_branches');
      } catch {
        // ignore storage failures
      }
      void clearQueryCacheStore();
      if (!window.location.pathname.includes('/login')) {
        window.location.href = '/login';
      }
    }
    throw new ApiError('Invalid credentials or session expired', 401, false);
  }

  if (res.status === 502 || res.status === 504 || res.status === 503) {
    let offlineMsg = `Server is starting up (Status ${res.status}). Please wait a few seconds.`;
    try {
      const cloned = res.clone();
      const body = await cloned.json();
      if (body?.message) offlineMsg = body.message;
    } catch {
      // ignore non-json 502/503
    }
    throw new ApiError(offlineMsg, res.status, true);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const text = await res.text();
    if (text.startsWith('<!DOCTYPE') || text.includes('<html')) {
      throw new ApiError(`Cannot reach Backend API at ${API_BASE}. Server may be waking up.`, res.status, true);
    }
    throw new ApiError(text || `Request failed with status ${res.status}`, res.status, false);
  }

  const data = await res.json();
  if (!res.ok) {
    throw new ApiError(data.message || `Request failed with status ${res.status}`, res.status, false);
  }

  const reqMethod = String(options.method || 'GET').toUpperCase();
  const epClean = endpoint.split('?')[0].toLowerCase();
  if (
    typeof window !== 'undefined' &&
    reqMethod !== 'GET' &&
    reqMethod !== 'HEAD' &&
    !epClean.startsWith('/auth/login') &&
    !epClean.startsWith('/auth/location') &&
    !epClean.startsWith('/auth/offline') &&
    !epClean.startsWith('/auth/logout') &&
    !epClean.startsWith('/notifications/') &&
    epClean !== '/loans/calculate'
  ) {
    window.dispatchEvent(new CustomEvent('app:mutation-success', { detail: { endpoint, method: reqMethod } }));
  }

  return data;
}

function cleanQuery(params?: Record<string, any>): string {
  if (!params) return '';
  const searchParams = new URLSearchParams();
  for (const [key, rawVal] of Object.entries(params)) {
    let val = rawVal;
    if (val && typeof val === 'object' && ('_id' in val || 'id' in val)) {
      val = (val as any)._id || (val as any).id;
    }
    const strVal = String(val ?? '').trim();
    if (
      strVal !== '' &&
      strVal !== 'undefined' &&
      strVal !== 'null' &&
      strVal !== '[object Object]'
    ) {
      searchParams.append(key, strVal);
    }
  }
  const str = searchParams.toString();
  return str ? `?${str}` : '';
}

export const api = {
  // Auth
  getSetupStatus: () => apiRequest('/auth/setup-status'),
  setupInitialAdmin: (data: any) => apiRequest('/auth/setup-initial', { method: 'POST', body: JSON.stringify(data) }),
  login: (credentials: any) => apiRequest('/auth/login', { method: 'POST', body: JSON.stringify(credentials) }),
  logout: () => apiRequest('/auth/logout', { method: 'POST', keepalive: true }),
  logoutAll: () => apiRequest('/auth/logout-all', { method: 'POST' }),
  changePassword: (data: { currentPassword: string; newPassword: string; clientType?: string; deviceLabel?: string }) =>
    apiRequest('/auth/change-password', { method: 'POST', body: JSON.stringify(data) }),
  updatePresenceLocation: (loc: { lat: number; lng: number; accuracy?: number; capturedAt?: string }) =>
    apiRequest('/auth/location', { method: 'POST', body: JSON.stringify(loc) }),
  getMe: () => apiRequest('/auth/me'),

  // Branches
  getBranches: () => apiRequest('/branches'),
  getBackupStatus: () => apiRequest('/branches/backup/status'),
  getDatabaseBackupCommand: (payload: { scope: 'ALL' | 'BRANCH'; branchId?: string; password: string }) => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const platform = /Macintosh|Mac OS X|Linux|X11/i.test(ua) && !/Windows/i.test(ua) ? 'unix' : 'windows';
    return apiRequest('/branches/backup/command', {
      method: 'POST',
      body: JSON.stringify({ ...payload, apiBase: getAbsoluteApiBase(), platform })
    });
  },
  downloadDatabaseBackup: async (payload: { scope: 'ALL' | 'BRANCH'; branchId?: string; password: string }) => {
    const token = authStorage.getToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Client-Type': isMobilePwa() ? 'PWA' : 'BROWSER'
    };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await fetch(`${API_BASE}/branches/backup`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });

    if (res.status === 401) {
      authStorage.clearAuth();
      if (!window.location.pathname.includes('/login')) {
        window.location.href = '/login';
      }
      throw new ApiError('Session expired. Please log in again.', 401, false);
    }

    if (!res.ok) {
      let msg = `Backup failed (HTTP ${res.status})`;
      try {
        const errBody = await res.json();
        if (errBody?.message) msg = errBody.message;
      } catch {
        // ignore non-json error body
      }
      throw new ApiError(msg, res.status, false);
    }

    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="?([^"]+)"?/i);
    const fileName = match ? match[1] : `VIGO_DB_Backup_${new Date().toISOString().slice(0, 10)}.zip`;
    const totalDocsHeader = res.headers.get('x-backup-docs');
    const totalDocs = totalDocsHeader ? Number(totalDocsHeader) : null;
    return { blob, fileName, totalDocs };
  },
  testBranchConnection: (mongoUri: string, excludeBranchId?: string) =>
    apiRequest('/branches/test-connection', { method: 'POST', body: JSON.stringify({ mongoUri, excludeBranchId }) }),
  createBranch: (data: any) => apiRequest('/branches', { method: 'POST', body: JSON.stringify(data) }),
  updateBranch: (id: string, data: any) => apiRequest(`/branches/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteBranch: (id: string) => apiRequest(`/branches/${id}`, { method: 'DELETE' }),

  // Users
  getUsers: (params?: any) => apiRequest(`/users${cleanQuery(params)}`),
  getUser: (id: string) => apiRequest(`/users/${id}`),
  createUser: (data: any) => apiRequest('/users', { method: 'POST', body: JSON.stringify(data) }),
  updateUser: (id: string, data: any) => apiRequest(`/users/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  updateRolePermissions: (data: any) => apiRequest('/users/role-permissions', { method: 'PUT', body: JSON.stringify(data) }),
  forceLogoutUser: (id: string) => apiRequest(`/users/${id}/force-logout`, { method: 'POST' }),
  approvePasswordChange: (id: string) => apiRequest(`/users/${id}/approve-password-change`, { method: 'POST' }),
  rejectPasswordChange: (id: string) => apiRequest(`/users/${id}/reject-password-change`, { method: 'POST' }),
  deleteUser: (id: string) => apiRequest(`/users/${id}`, { method: 'DELETE' }),

  // Customers
  getCustomers: (params?: any) => apiRequest(`/customers${cleanQuery(params)}`),
  getCustomer: (id: string) => apiRequest(`/customers/${id}`),
  checkCustomerDuplicate: (params?: any) => apiRequest(`/customers/check-duplicate${cleanQuery(params)}`),
  createCustomer: (data: any) => apiRequest('/customers', { method: 'POST', body: JSON.stringify(data) }),
  updateCustomer: (id: string, data: any) => apiRequest(`/customers/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteCustomer: (id: string) => apiRequest(`/customers/${id}`, { method: 'DELETE' }),

  // Groups
  getGroups: (params?: any) => apiRequest(`/groups${cleanQuery(params)}`),
  getGroup: (id: string) => apiRequest(`/groups/${id}`),
  createGroup: (data: any) => apiRequest('/groups', { method: 'POST', body: JSON.stringify(data) }),
  updateGroup: (id: string, data: any) => apiRequest(`/groups/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteGroup: (id: string) => apiRequest(`/groups/${id}`, { method: 'DELETE' }),

  // Loans
  getLoans: (params?: any) => apiRequest(`/loans${cleanQuery(params)}`),
  getLoan: (id: string) => apiRequest(`/loans/${id}`),
  updateLoan: (id: string, data: any) => apiRequest(`/loans/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteLoan: (id: string) => apiRequest(`/loans/${id}`, { method: 'DELETE' }),
  getLoanPresets: () => apiRequest('/loans/presets'),
  getLoanTiers: () => apiRequest('/loan-tiers'),
  createLoanTier: (data: any) => apiRequest('/loan-tiers', { method: 'POST', body: JSON.stringify(data) }),
  updateLoanTier: (id: string, data: any) => apiRequest(`/loan-tiers/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteLoanTier: (id: string) => apiRequest(`/loan-tiers/${id}`, { method: 'DELETE' }),
  resetLoanTiers: () => apiRequest('/loan-tiers/reset-canonical', { method: 'POST' }),
  calculateLoan: (data: any) => apiRequest('/loans/calculate', { method: 'POST', body: JSON.stringify(data) }),
  applyLoan: (data: any) => apiRequest('/loans/apply', { method: 'POST', body: JSON.stringify(data) }),
  createManagerLoan: (data: any) => apiRequest('/loans/create-manager-loan', { method: 'POST', body: JSON.stringify(data) }),
  assignLoanStaff: (id: string, staffId: string, transferType: 'PERMANENT' | 'TEMPORARY' = 'PERMANENT', remarks?: string) => 
    apiRequest(`/loans/${id}/assign-staff`, { method: 'PUT', body: JSON.stringify({ staffId, transferType, remarks }) }),
  transferLoanBulk: (data: { loanIds: string[]; staffId: string; transferType: 'PERMANENT' | 'TEMPORARY'; remarks?: string }) =>
    apiRequest('/loans/transfer-bulk', { method: 'POST', body: JSON.stringify(data) }),
  verifyLoan: (id: string, data: any) => apiRequest(`/loans/${id}/verify`, { method: 'POST', body: JSON.stringify(data) }),
  approveLoan: (id: string, remarks?: string) => apiRequest(`/loans/${id}/approve`, { method: 'POST', body: JSON.stringify({ remarks }) }),
  rejectLoan: (id: string, remarks?: string) => apiRequest(`/loans/${id}/reject`, { method: 'POST', body: JSON.stringify({ remarks }) }),
  disburseLoan: (id: string, disbursementDate?: string) => apiRequest(`/loans/${id}/disburse`, { method: 'POST', body: JSON.stringify({ disbursementDate }) }),
  getSettlementQuote: (id: string, settlementDate?: string) =>
    apiRequest(`/loans/${id}/settlement-quote${cleanQuery({ settlementDate })}`),
  settleLoan: (id: string, data: any) => apiRequest(`/loans/${id}/settle`, { method: 'POST', body: JSON.stringify(data) }),
  returnSavings: (id: string, data: any) => apiRequest(`/loans/${id}/return-savings`, { method: 'POST', body: JSON.stringify(data) }),

  // Field Enquiries (Collection Staff & Manager)
  getEnquiries: (params?: any) => apiRequest(`/enquiries${cleanQuery(params)}`),
  createEnquiry: (data: any) => apiRequest('/enquiries', { method: 'POST', body: JSON.stringify(data) }),
  reviewEnquiry: (id: string, data: { status: 'APPROVED' | 'REJECTED'; managerRemarks: string }) => 
    apiRequest(`/enquiries/${id}/review`, { method: 'PUT', body: JSON.stringify(data) }),
  submitEnquiryKyc: (id: string, data: any) => 
    apiRequest(`/enquiries/${id}/kyc`, { method: 'POST', body: JSON.stringify(data) }),
  submitEnquiryMemberKyc: (id: string, data: any) =>
    apiRequest(`/enquiries/${id}/member-kyc`, { method: 'POST', body: JSON.stringify(data) }),
  deleteEnquiryMember: (id: string, memberIndex: number) =>
    apiRequest(`/enquiries/${id}/member/${memberIndex}`, { method: 'DELETE' }),
  deleteEnquiry: (id: string) => apiRequest(`/enquiries/${id}`, { method: 'DELETE' }),

  // Collections
  getDailySheet: (params?: any) => apiRequest(`/collections/daily-sheet${cleanQuery(params)}`),
  getWeeklySheet: (params?: any) => apiRequest(`/collections/weekly-sheet${cleanQuery(params)}`),
  getStaffCollections: (params?: any) => apiRequest(`/collections/staff-summary${cleanQuery(params)}`),
  getStaffList: (params?: any) => apiRequest(`/collections/staff-list${cleanQuery(params)}`),
  recordCollection: (data: any) => apiRequest('/collections/record', { method: 'POST', body: JSON.stringify(data) }),
  recordGroupCollection: (data: any) => apiRequest('/collections/record-group', { method: 'POST', body: JSON.stringify(data) }),
  syncOfflineCollectionsBatch: (data: { items: any[] }) => apiRequest('/collections/sync-batch', { method: 'POST', body: JSON.stringify(data) }),
  getReceipt: (receiptNumber: string) => apiRequest(`/collections/receipt/${receiptNumber}`),
  reversePayment: (id: string, reason: string) => apiRequest(`/collections/reverse/${id}`, { method: 'POST', body: JSON.stringify({ reason }) }),
  getReversalRequests: (params?: any) => apiRequest(`/collections/reversal-requests${cleanQuery(params)}`),
  requestCollectionReversal: (data: { paymentId: string; reason: string }) =>
    apiRequest('/collections/reversal-requests', { method: 'POST', body: JSON.stringify(data) }),
  approveCollectionReversal: (id: string, reviewNotes?: string) =>
    apiRequest(`/collections/reversal-requests/${id}/approve`, { method: 'POST', body: JSON.stringify({ reviewNotes }) }),
  rejectCollectionReversal: (id: string, reviewNotes?: string) =>
    apiRequest(`/collections/reversal-requests/${id}/reject`, { method: 'POST', body: JSON.stringify({ reviewNotes }) }),
  deleteReversalRequest: (id: string) =>
    apiRequest(`/collections/reversal-requests/${id}`, { method: 'DELETE' }),

  // Pending
  getPending: (params?: any) => apiRequest(`/pending${cleanQuery(params)}`),
  recordFollowUp: (data: any) => apiRequest('/pending/follow-up', { method: 'POST', body: JSON.stringify(data) }),

  // Cashbook & Daily Ledger & Denominations
  getCashbook: (params?: any) => apiRequest(`/cashbook${cleanQuery(params)}`),
  getDailyLedger: (params?: any) => apiRequest(`/cashbook/daily-ledger${cleanQuery(params)}`),
  getDenominations: (params?: any) => apiRequest(`/cashbook/denominations${cleanQuery(params)}`),
  saveDenominations: (data: any) => apiRequest('/cashbook/denominations', { method: 'POST', body: JSON.stringify(data) }),
  reviewStaffDenomination: (data: any) => apiRequest('/cashbook/denominations/review', { method: 'POST', body: JSON.stringify(data) }),
  getPreviousDayDenomRequests: (params?: any) => apiRequest(`/cashbook/denominations/previous-day-requests${cleanQuery(params)}`),
  reviewPreviousDayDenomRequest: (id: string, data: { action: 'APPROVE' | 'REJECT'; reviewNotes?: string }) =>
    apiRequest(`/cashbook/denominations/previous-day-requests/${id}/review`, { method: 'PUT', body: JSON.stringify(data) }),
  createCashbookEntry: (data: any) => apiRequest('/cashbook/entry', { method: 'POST', body: JSON.stringify(data) }),
  getTakeToCover: (params?: any) => apiRequest(`/cashbook/take-to-cover${cleanQuery(params)}`),
  createTakeToCover: (data: any) => apiRequest('/cashbook/take-to-cover', { method: 'POST', body: JSON.stringify(data) }),
  updateTakeToCover: (id: string, data: any) => apiRequest(`/cashbook/take-to-cover/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteTakeToCover: (id: string, params?: any) => apiRequest(`/cashbook/take-to-cover/${id}${cleanQuery(params)}`, { method: 'DELETE' }),
  getCashBankNotes: (params?: any) => apiRequest(`/cashbook/cash-bank-notes${cleanQuery(params)}`),
  createCashBankNote: (data: any) => apiRequest('/cashbook/cash-bank-notes', { method: 'POST', body: JSON.stringify(data) }),
  updateCashBankNote: (id: string, data: any) => apiRequest(`/cashbook/cash-bank-notes/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteCashBankNote: (id: string, params?: any) => apiRequest(`/cashbook/cash-bank-notes/${id}${cleanQuery(params)}`, { method: 'DELETE' }),

  // Expenses
  getExpenses: (params?: any) => apiRequest(`/expenses${cleanQuery(params)}`),
  getExpenseCategories: () => apiRequest('/expenses/categories'),
  createExpenseCategory: (name: string) => apiRequest('/expenses/categories', { method: 'POST', body: JSON.stringify({ name }) }),
  deleteExpenseCategory: (name: string) => apiRequest('/expenses/categories', { method: 'DELETE', body: JSON.stringify({ name }) }),
  createExpense: (data: any) => apiRequest('/expenses', { method: 'POST', body: JSON.stringify(data) }),
  updateExpense: (id: string, data: any) => apiRequest(`/expenses/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteExpense: (id: string) => apiRequest(`/expenses/${id}`, { method: 'DELETE' }),
  approveExpense: (id: string) => apiRequest(`/expenses/${id}/approve`, { method: 'PUT' }),
  rejectExpense: (id: string, reason?: string) => apiRequest(`/expenses/${id}/reject`, { method: 'PUT', body: JSON.stringify({ reason }) }),

  // Transfers
  getTransfers: (params?: any) => apiRequest(`/transfers${cleanQuery(params)}`),
  createTransfer: (data: any) => apiRequest('/transfers', { method: 'POST', body: JSON.stringify(data) }),
  receiveTransfer: (id: string, data?: { receivedDate?: string }) =>
    apiRequest(`/transfers/${id}/receive`, { method: 'POST', body: JSON.stringify(data || {}) }),
  updateTransfer: (id: string, data: any) => apiRequest(`/transfers/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteTransfer: (id: string) => apiRequest(`/transfers/${id}`, { method: 'DELETE' }),

  // Reports
  getDailyReport: (params?: any) => apiRequest(`/reports/daily${cleanQuery(params)}`),
  getWeeklyReport: (params?: any) => apiRequest(`/reports/weekly${cleanQuery(params)}`),
  getMonthlyReport: (params?: any) => apiRequest(`/reports/monthly${cleanQuery(params)}`),
  getPendingEmiReport: (params?: any) => apiRequest(`/reports/pending-emi${cleanQuery(params)}`),
  getProfitLossReport: (params?: any) => apiRequest(`/reports/profit-loss${cleanQuery(params)}`),
  getBranchWiseReport: () => apiRequest('/reports/branch-wise'),

  // Dashboard
  getDashboardMetrics: (params?: any) => apiRequest(`/dashboard/metrics${cleanQuery(params)}`),
  getDashboardCharts: (params?: any) => apiRequest(`/dashboard/charts${cleanQuery(params)}`),

  // Master Database & Ledger Management
  getMasterDataStats: (params?: any) => apiRequest(`/master-data/stats${cleanQuery(params)}`),
  getMasterCustomers: (params?: any) => apiRequest(`/master-data/customers${cleanQuery(params)}`),
  updateMasterCustomer: (id: string, data: any) => apiRequest(`/master-data/customers/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteMasterCustomer: (id: string, cascade?: boolean) => apiRequest(`/master-data/customers/${id}${cascade ? '?cascade=true' : ''}`, { method: 'DELETE' }),
  mergeCustomers: (data: { sourceCustomerId: string; targetCustomerId: string }) => apiRequest('/customers/merge', { method: 'POST', body: JSON.stringify(data) }),
  mergeMasterCustomers: (data: { sourceCustomerId: string; targetCustomerId: string }) => apiRequest('/master-data/customers/merge', { method: 'POST', body: JSON.stringify(data) }),
  autoDeduplicateCustomers: () => apiRequest('/master-data/customers/auto-deduplicate', { method: 'POST' }),
  getMasterLoans: (params?: any) => apiRequest(`/master-data/loans${cleanQuery(params)}`),
  updateMasterLoan: (id: string, data: any) => apiRequest(`/master-data/loans/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteMasterLoan: (id: string) => apiRequest(`/master-data/loans/${id}`, { method: 'DELETE' }),
  getMasterLoanInstallments: (loanId: string) => apiRequest(`/master-data/loans/${loanId}/installments`),
  updateMasterInstallment: (id: string, data: any) => apiRequest(`/master-data/installments/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  updateMasterPayment: (id: string, data: any) => apiRequest(`/master-data/payments/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  realignLoanScheduleDates: (loanId: string) => apiRequest(`/master-data/loans/${loanId}/realign-schedule-dates`, { method: 'POST' }),
  getMasterGroups: (params?: any) => apiRequest(`/master-data/groups${cleanQuery(params)}`),
  updateMasterGroup: (id: string, data: any) => apiRequest(`/master-data/groups/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteMasterGroup: (id: string, cascade?: boolean) => apiRequest(`/master-data/groups/${id}${cascade ? '?cascade=true' : ''}`, { method: 'DELETE' }),
  getMasterPayments: (params?: any) => apiRequest(`/master-data/payments${cleanQuery(params)}`),
  deleteMasterPayment: (id: string) => apiRequest(`/master-data/payments/${id}`, { method: 'DELETE' }),
  getMasterCashTransactions: (params?: any) => apiRequest(`/master-data/cash-transactions${cleanQuery(params)}`),
  updateMasterCashTransaction: (id: string, data: any) => apiRequest(`/master-data/cash-transactions/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteMasterCashTransaction: (id: string) => apiRequest(`/master-data/cash-transactions/${id}`, { method: 'DELETE' }),

  // KM Meter & Fuel Tracker
  getKmLogs: (params?: any) => apiRequest(`/km-logs${cleanQuery(params)}`),
  createKmLog: (data: any) => apiRequest('/km-logs', { method: 'POST', body: JSON.stringify(data) }),
  reviewKmLog: (id: string, data: { action: 'APPROVE' | 'REJECT'; rejectionReason?: string }) =>
    apiRequest(`/km-logs/${id}/review`, { method: 'POST', body: JSON.stringify(data) }),
  approveStaffKmLogs: (data: { branchId?: string; staffId: string; date?: string }) =>
    apiRequest('/km-logs/approve-staff', { method: 'POST', body: JSON.stringify(data) }),
  payKmLogs: (data: { logIds: string[]; ratePerKm: number; paymentMethod?: 'CASH' | 'BANK'; paymentDate?: string }) =>
    apiRequest('/km-logs/pay', { method: 'POST', body: JSON.stringify(data) }),
  requestDeleteKmLog: (id: string, reason?: string) =>
    apiRequest(`/km-logs/${id}/request-delete`, { method: 'POST', body: JSON.stringify({ reason }) }),
  reviewKmDeleteRequest: (id: string, action: 'APPROVE' | 'REJECT') =>
    apiRequest(`/km-logs/${id}/review-delete`, { method: 'POST', body: JSON.stringify({ action }) }),
  deleteKmLog: (id: string) => apiRequest(`/km-logs/${id}`, { method: 'DELETE' }),

  // Audit Logs (Collection deletion logs - view by Manager/Admin, delete ONLY Admin)
  getLogs: (params?: any) => apiRequest(`/logs${cleanQuery(params)}`),
  getSecurityLogs: (params?: any) => apiRequest(`/logs/security${cleanQuery(params)}`),
  getDeletedRecords: (params?: any) => apiRequest(`/logs/deleted-records${cleanQuery(params)}`),
  deleteLog: (id: string) => apiRequest(`/logs/${id}`, { method: 'DELETE' }),

  // Notifications
  getNotifications: (params?: any) =>
    apiRequest(`/notifications${cleanQuery(params)}`, { cache: 'no-store' }),
  markNotificationRead: (id: string) => apiRequest(`/notifications/${id}/read`, { method: 'PATCH' }),
  markAllNotificationsRead: () => apiRequest('/notifications/mark-all-read', { method: 'POST' }),
  deleteNotification: (id: string) => apiRequest(`/notifications/${id}`, { method: 'DELETE' }),
  deleteNotificationForAll: (id: string) => apiRequest(`/notifications/${id}/all`, { method: 'DELETE' }),
  deleteAllNotificationsForAll: () => apiRequest('/notifications/all', { method: 'DELETE' }),
  getPushVapidKey: () => apiRequest('/notifications/push/vapid-key'),
  subscribePush: (data: any) => apiRequest('/notifications/push/subscribe', { method: 'POST', body: JSON.stringify(data) }),
  unsubscribePush: (data?: any) => apiRequest('/notifications/push/unsubscribe', { method: 'POST', body: JSON.stringify(data || {}) }),

  // Reloan Pipeline
  getReloans: (params?: any) => apiRequest(`/reloans${cleanQuery(params)}`),
  setCustomerNoReloan: (customerId: string, data: { noReloan: boolean; reason?: string }) =>
    apiRequest(`/reloans/customers/${customerId}/no-reloan`, { method: 'PATCH', body: JSON.stringify(data) }),

  // Partner Investments & Capital Ledger
  getPartners: (params?: any) => apiRequest(`/partners${cleanQuery(params)}`),
  getPartnerOptions: () => apiRequest('/partners/options'),
  createPartner: (data: any) => apiRequest('/partners', { method: 'POST', body: JSON.stringify(data) }),
  updatePartner: (id: string, data: any) => apiRequest(`/partners/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deletePartner: (id: string) => apiRequest(`/partners/${id}`, { method: 'DELETE' }),
  createPartnerTransaction: (data: any) =>
    apiRequest('/partners/transactions', { method: 'POST', body: JSON.stringify(data) }),
  deletePartnerTransaction: (id: string) =>
    apiRequest(`/partners/transactions/${id}`, { method: 'DELETE' }),
  syncPartnersFromCashbook: () =>
    apiRequest('/partners/sync-cashbook', { method: 'POST' }),

  // Health Check
  pingHealth: () => fetch(`${API_BASE}/health`).then(r => r.json()).catch(() => null)
};
