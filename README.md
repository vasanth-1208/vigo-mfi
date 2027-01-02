# VIGO Micro Finance Management System (MFI Core Banking)

A full-stack, multi-branch microfinance core banking platform built with **React 19**, **TypeScript**, **Express**, and **MongoDB**. Designed to run branch operations, weekday/monthly route collections, loan ledgers, double-entry cashbook accounting, delinquency follow-ups, multi-database backups, and styled Excel reporting in one offline-capable PWA.

---

## 1. Key Capabilities

### Role-Based Access & Multi-Branch Isolation
Access control is enforced across both API middleware (`server/src/middleware/roles.ts`) and UI routing (`client/src/utils/permissions.ts`) with optional per-user granular page permissions (`branchPermissions` & `allowedPages`):

| Role | Branch Visibility | Permissions |
| --- | --- | --- |
| **`MAIN_ADMIN`** | All branches | Unrestricted global access, branch DB infrastructure & backup exports (`/branches`), loan approvals, staff & master data management |
| **`BRANCH_ADMIN`** | Assigned branch (read/write) + other branches (**read-only**) | Full operational edits/deletes within assigned branch; cross-branch views locked to read-only (`GET` only); `/branches` restricted |
| **`BRANCH_MANAGER`** | Assigned branch **only** | Full operational edit/delete capabilities within assigned branch; cannot view or switch to other branches; `/branches` restricted |
| **`COLLECTION_STAFF`** | Assigned branch **only** | Scoped to assigned routes/groups (`/groups`, `/enquiries`, `/collections`, `/km-tracker`) with offline route prefetching and outbox sync |

### Dynamic Multi-Tenant MongoDB Routing (Primary + Dedicated Branch DBs)
- **Primary + Per-Branch Dedicated Pools (`server/src/config/tenantContext.ts`):** Every branch (`Branch` model) runs either in `PRIMARY` mode (sharing the main cluster) or `DEDICATED` mode (its own isolated MongoDB cluster configured in `/branches`, encrypted at rest via AES-256-GCM in `server/src/utils/uriCrypto.ts`, tested via `POST /api/branches/test-connection`).
- **Tenant Context Switching:** `withTenant(branchId, fn)` and `mapAcrossUserBranches(...)` route tenant-scoped models (`Customer`, `Group`, `Loan`, `Installment`, `Payment`, `CashTransaction`, `CashBankNote`, `Expense`, `Denomination`, `DenominationChangeRequest`, `FollowUp`, `KmLog`, `Enquiry`, `CollectionDeletionRequest`, `DailyLedgerSnapshot`, `DashboardSnapshot`, `TakeToCover`, `Partner`, `PartnerTransaction`, `AuditLog`, `Counter`) seamlessly to the correct MongoDB connection pool while keeping shared models (`User`, `Branch`, `LoanTier`, `Settings`, `Notification`, `PushSubscription`, `BackupTicket`, `AuthSecurityLog`) on Primary.

### Password-Gated Multi-Database Backup & CLI Export
- **Full & Single-Branch Lossless ZIP (`server/src/services/backupService.ts`, `server/src/utils/zipBuilder.ts`):** `MAIN_ADMIN` can export either all branches + `_shared/` global collections (`POST /api/branches/backup`) or any single branch (`PRIMARY` or `DEDICATED`) from `/branches` (`DbBackupModal.tsx`).
- **Credential Redaction & Audit Trail:** Strips `passwordHash`, `pendingPasswordChange`, `tokenVersion`, `activeSessionId`, and `mongoUriEncrypted` before zipping; logs `DB_BACKUP_EXPORTED` events in `AuthSecurityLog` and surfaces a 3-day overdue reminder (`DbBackupStatusPill.tsx`).
- **Any-PC Short-Code CLI Download:** `POST /api/branches/backup/command` issues a short-lived one-time `BackupTicket` (`?code=...`) for `GET /api/branches/backup/cli` so admins can download large ZIPs directly from any terminal via `curl.exe`.

### Core Operational Modules
- **Dashboard (`/`)**: Executive financial overview, vault cash/bank balances, `P/O/B` (% Pending / Overdue / Bad Debts of Total O/S) metrics, freeze-at-vault-close daily/historical snapshots (`DashboardSnapshot`), and branch portfolio KPIs (`ACTIVE`, `LIVE_OD`, `CLOSED_OD`, `BAD_DEBT`).
- **Customers Directory (`/customers`, `/customers/:id`)**: Paginated directory with strict 10-digit phone, 12-digit Aadhaar/Smart Card, Voter ID, and PAN validation (`phoneValidation.ts`), GPS house coordinates (`CustomerLocationModal.tsx`), consolidated per-customer **On-Time Payment %**, **Loan Account Statements PDF** (`loanStatementPdf.ts`), 1-tap SMS/WhatsApp actions, **Duplicate Customer Merge** (`customerMergeService.ts`), and Excel export (`GET /api/customers/export`).
- **Groups & Routes (`/groups`, `/groups/:id`)**: Weekday (`MONDAY`–`SATURDAY`) and `MONTHLY` routes (automatically shifting Sunday monthly installments to Saturday), **4-tab filtering (`LIVE`, `OVERDUE`, `CLOSED`, `ALL`)**, and strict branch-scoped Group Head customer linking (`GroupHeadCustomerSelect.tsx`).
- **Loan Enquiries (`/enquiries`)**: Field intake, multi-member KYC verification checklists with existing-customer auto-fill, GPS capture, and promotion to formal loans.
- **Loans (`/loans`, `/loans/:id`) & Reloan Eligible (`/reloan`)**: Database-backed product templates (`LoanTier` in `/loan-tiers`) or custom amortization schedules, collector assignment (`resolveStaffAssignment` scoped by `branchId`), per-loan **On-Time Payment %** (`onTimeStats.ts`), Last Paid Date tracking, printable **Loan Account Statements PDF**, reloan eligibility (`reloanRoutes.ts`), early settlement discount logic (`earlySettlementService.ts`), and closure savings refunds (`returnSavings` from Branch Vault or Staff Handover).
- **Relational Data Sync Rules (`server/src/utils/entitySyncHelpers.ts`):**
  - Editing a **Customer** (in `/customers`, `/customers/:id`, or `/master-data`) cascades profile & KYC `verification.*` updates to all of that borrower's Loans plus any linked Group Head fields.
  - Editing a **Loan** (in `/loans` or `/loans/:id`) updates only that Loan and the linked Customer (+ Group Head fields if matched), leaving historical closed loans untouched.
  - Editing a **Group** (in `/groups`, `/groups/:id`, or `/master-data`) resolves `headCustomerId` and `staffId` strictly within the branch and syncs open Loans.
- **Collections (`/collections`) & Collection Card (`/loans/:id/collection-card`)**: Consolidated and weekday/monthly sheets (`LIVE` / `OVERDUE` / `ALL`), Principal/Interest/Savings allocation previews, FIFO & `targetInstallmentOnly` partial/advance payments, upcoming-route individual `Mark Paid` **Previous Pending vs. This Week** selector, pending partial & unpaid days display, **1-Tap SMS & WhatsApp** receipts/reminders in **English & Tamil** (`CustomerContactActions.tsx`, `customerMessaging.ts`), receipt GPS capture (`GpsPromptHost.tsx`), `BANK_TRANSFER` (`CA`) holding until Staff Denomination `S1`/`S2` approval, reversal approval workflow (`CollectionDeletionRequest`), and printable passbook cards (`Branch.cardConfig` + `Settings.collectionCardTemplate`).
- **Overdue & Bad Debts (`/pending`)**: Delinquency tracking (`pendingService.ts`), customer follow-ups (`FollowUp`) with **Next Action Date & optional Time**, **Last Paid Date**, collected-savings offset balances, 1-tap SMS/WhatsApp actions, and Excel exports (`GET /api/pending/export` with `Loan Date (IST)` and `Overdue Period` columns).
- **Cashbook (`/cashbook`), Expenses (`/expenses`), & Transfers (`/transfers`)**: Double-entry vault cash/bank ledger (`CashTransaction` + `DailyLedgerSnapshot`), 2×/day Staff Denomination `S1`/`S2` handovers (including negative net reimbursement support & `MAIN_ADMIN` approval workflow via `DenominationChangeRequest` for previous-day entries), multi-CA tracking (`currentAccounts`), multi-day rollover engine (`vaultClosedAt`, `s2ClosedAt`, `UNAPPROVED_HANDOVER`), `SAVINGS RETURN REFUND` net handover adjustment, **Take to Cover Amount** with staff tracking (`TakeToCoverPanel.tsx`), standalone **Cash ↔ Bank Notes** register (`CashBankNotesPanel.tsx` / `CashBankNote`), branch-scoped Expenses & Categories (`Settings.expenseCategories`) with **Expenses % of Total O/S** card and `BRANCH_ADMIN` → `MAIN_ADMIN` backdated approval workflow, paired cross-cluster Inter-Branch Transfers (`BranchTransfer`), and multi-sheet `.xlsx` exports (`cashbookExportService.ts`).
- **Partner Investments (`/partners`)**: Admin-controlled Z-Ledger capital contributions, opening balances, capital withdrawals, profit/dividend payouts, relieving settlements, share transfers, and Cashbook sync (`Partner`, `PartnerTransaction`, `partnerRoutes.ts`, `PartnerInvestments.tsx`).
- **KM Tracker (`/km-tracker`)**: Daily staff trip logs (`KmLog`), manager approval, and fuel allowance payout vouchers (`KmFuelLedgerPanel.tsx` / `kmRoutes.ts`).
- **Reports (`/reports`), Master Data (`/master-data`), Staff (`/staff`), Notifications (`/notifications`), & Logs (`/logs`)**: Comprehensive daily/weekly/monthly/P&L/pending/portfolio reports & **ExcelJS** `.xlsx` exports (`reportService.ts`), administrative inline/modal database editing (`masterDataRoutes.ts`), per-staff preferences (`collectionsViewMode` + default `messageLanguage` `EN`/`TA`), **Web Push (VAPID) notifications** (`notificationService.ts`, `PushSubscription`, `pushNotifications.ts` scoped by `tokenVersion` & cleared on logout), force-logout (`userRoutes.ts`), and audit/security logs (`AuditLog`, `DeletedRecord`, `AuthSecurityLog`).

### Performance, Offline PWA & Database Optimization
- **Database Indexes & Compact Schema:** ESR-ordered compound indexes (`{ branchId: 1, status: 1, dueDate: 1 }`, `{ branchId: 1, status: 1, paidDate: 1 }`) and partial index (`loanId_1_status_1_installmentNumber_1` filtered to unpaid statuses) on `Installment`, branch-scoped compound indexes on `Loan` & `Group`, `$group` latest-receipt aggregation on route sheets, tight `.select()` projections, and `Loan.weekSplit` removed (all schedule rows stored cleanly in `installments`).
- **Offline PWA (`client/src/utils/`):** TanStack Query `offlineFirst` IndexedDB persistence, build-time service worker precache (`client/vite.config.ts`), `COLLECTION_STAFF` 7-day route prefetch + `syncOfflineOutbox`, and gzip response compression (`server/src/index.ts`).

---

## 2. Directory Layout

```text
VIGO MFI/
├── client/                  # React 19 + TypeScript + Vite 8 + Tailwind CSS v4 PWA frontend
│   ├── public/              # PWA icons, manifest.json, sw.js, Cloudflare _redirects & _headers
│   └── src/
│       ├── components/      # Layout, Navbar, Sidebar, MobileBottomNav, DbBackupModal,
│       │                    # CashBankNotesPanel, CustomerContactActions, GroupHeadCustomerSelect,
│       │                    # CustomerLocationModal, KmFuelLedgerPanel, TakeToCoverPanel, SortableTh,
│       │                    # StatCard, DetailPrevNextNav, UiConfirmHost, etc.
│       ├── context/         # App contexts (Auth, Branch, Pwa, Sidebar, Theme)
│       ├── pages/           # Dashboard, Customers, CustomerDetail, Groups, GroupDetail,
│       │                    # LoanEnquiries, Loans, LoanDetail, LoanTiers, ReloanEligible,
│       │                    # Collections, CollectionCard, Pending, Cashbook, Expenses, Transfers,
│       │                    # KmTracker, Reports, MasterData, PartnerInvestments, Branches, Staff,
│       │                    # UserDetail, Notifications, Logs
│       ├── services/        # Typed API client (api.ts)
│       └── utils/           # Permissions, offline IndexedDB cache & outbox, pushNotifications,
│                            # customerMessaging, onTimeStats, loanStatementPdf, phone/ID/schedule helpers
├── server/                  # Node.js + Express 4 + TypeScript + Mongoose 8 backend
│   ├── scripts/             # Maintenance utilities
│   └── src/
│       ├── __tests__/       # 17 Vitest integration & edge-case test suites
│       ├── config/          # env.ts, db.ts, tenantContext.ts (Primary + Dedicated DB pooling)
│       ├── middleware/      # auth.ts, roles.ts, errorHandler.ts
│       ├── models/          # AuditLog, AuthSecurityLog, BackupTicket, Branch, BranchTransfer,
│       │                    # CashBankNote, CashTransaction, CollectionDeletionRequest, Counter,
│       │                    # Customer, DailyLedgerSnapshot, DashboardSnapshot, DeletedRecord,
│       │                    # Denomination, DenominationChangeRequest, Enquiry, Expense, FollowUp,
│       │                    # Group, Installment, KmLog, Loan, LoanTier, Notification, Partner,
│       │                    # PartnerTransaction, Payment, PushSubscription, Settings, TakeToCover, User
│       ├── routes/          # auth, branch, cashbook, collection, customer, dashboard, enquiry,
│       │                    # expense, group, km, loan, loanTier, log, masterData, notification,
│       │                    # partner, pending, reloan, report, transfer, user
│       ├── services/        # backupService, cashbookExportService, cashbookService, customerMergeService,
│       │                    # customerService, earlySettlementService, expenseService, loanCalculator,
│       │                    # notificationService, pendingService, receiptService, reportService
│       └── utils/           # auditLogger, branchScope, dateUtils, entitySyncHelpers, ledgerReceipts,
│                            # loanNumberSearch, loanStatus, locationParser, onTimeStats, permissions,
│                            # phoneValidation, securityLogger, uriCrypto, zipBuilder
├── package.json             # Root workspace scripts
├── .env.example             # Backend environment variable template
└── render.yaml              # Render deployment blueprint
```

---

## 3. Technology Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, React Router v7, TanStack Query v5, Lucide React, Oxlint
- **Backend**: Node.js, Express 4, TypeScript, Mongoose 8, JSON Web Tokens (`jsonwebtoken`), `bcryptjs`, `exceljs`, `web-push`, Vitest, Supertest
- **Database**: MongoDB Atlas (`vigo_mfi` primary database + dynamic per-branch `DEDICATED` MongoDB clusters configured via `/branches`)

---

## 4. Local Setup & Running

### 1. Install Dependencies
```powershell
npm install
npm --prefix server install
npm --prefix client install
```

### 2. Configure Environment Variables

**Backend (`server/.env` or root `.env`, see `.env.example`):**
```env
PORT=5000
NODE_ENV=development
MONGODB_URI=mongodb+srv://<username>:<password>@cluster0.mongodb.net/vigo_mfi?retryWrites=true&w=majority
JWT_SECRET=your_jwt_secret_key_here
JWT_EXPIRES_IN=24h
CORS_ORIGIN=*

# Optional: VAPID Web Push keys for background PWA alerts
VAPID_PUBLIC_KEY=your_vapid_public_key
VAPID_PRIVATE_KEY=your_vapid_private_key
VAPID_SUBJECT=mailto:vigomfi@gmail.com
```

**Frontend (`client/.env`, see `client/.env.example`):**
```env
# Uses Vite dev proxy (/api -> http://127.0.0.1:5000):
VITE_API_URL=/api
```

### 3. Start Development Servers
```powershell
# Terminal 1 — Backend API (http://localhost:5000)
npm run dev:server

# Terminal 2 — Frontend Client (http://localhost:3000)
npm run dev:client
```

### 4. First-Time System Initialization
1. Open `http://localhost:3000` against an empty MongoDB database.
2. When no user exists yet, `/login` presents **First-Time System Initialization** to create the initial `MAIN_ADMIN` account (locks automatically once created).

---

## 5. Available Scripts & Testing

| Command | Description |
| --- | --- |
| `npm run dev:server` | Start Express API with hot reload on port `5000` |
| `npm run dev:client` | Start Vite dev server on port `3000` (proxies `/api` to `127.0.0.1:5000`) |
| `npm run build:server` | Compile backend (`tsc` in `server/`) |
| `npm run build:client` | Typecheck (`tsc -b`) and build Vite PWA (`client/dist/`) |
| `npm run build` | Build both server and client |
| `npm start` | Start compiled production server (`node server/dist/index.js`) |
| `npm test` | Run backend Vitest suites |

Backend Vitest suites (`server/src/__tests__/`, **17 suites** using `MongoMemoryServer`):
- `batch19_changes.test.ts`, `branch_isolation.test.ts`, `db_backup.test.ts`, `dynamic_branch_db.test.ts`, `edge_cases_100.test.ts`, `edge_cases_260.test.ts`, `features.test.ts`, `full_system.test.ts`, `groups_4tabs.test.ts`, `location_signal_100.test.ts`, `money_concurrency.test.ts`, `money_inputs.test.ts`, `monthly_sunday_to_saturday.test.ts`, `partner_and_timestamps.test.ts`, `post_commit_250.test.ts`, `security_regression.test.ts`, `workflow.test.ts`

```powershell
# Recommended serial run to avoid MongoMemoryServer parallel CPU contention:
cd server && npx vitest run --no-file-parallelism

# Frontend lint:
npm --prefix client run lint
```

---

## 6. Deployment

- **Backend (Render — `render.yaml`)**: Node web service rooted at `server/` (`npm install --include=dev && npm run build` -> `npm start`) with `MONGODB_URI`, optional `MONGODB_URI_SECOND`/`SECONDARY_BRANCH_CODE`, `JWT_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (`mailto:vigomfi@gmail.com`) set in Render environment variables.
- **Frontend (Cloudflare Pages — `client/public/_redirects` & `_headers`)**: Built via `npm --prefix client ci && npm --prefix client run build` (`VITE_API_URL=https://vigo-mfi-cf.onrender.com`), with SPA fallback routing in `_redirects`.
