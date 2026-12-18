# VIGO Micro Finance Management System (MFI Core Banking)

A full-stack, multi-branch microfinance core management system built with **React 19**, **TypeScript**, **Express**, and **MongoDB**, designed to run branch operations, weekday/monthly route collections, loan ledgers, double-entry cashbook accounting, delinquency follow-ups, and Excel reporting in one unified offline-capable web application (PWA).

---

## 1. Key Capabilities

### Role-Based Access & Multi-Branch Isolation
Access control is enforced across both API middleware (`server/src/middleware/roles.ts`) and UI routing (`client/src/utils/permissions.ts`) with optional per-user `allowedPages` customization:

| Role | Branch Visibility | Permissions |
| --- | --- | --- |
| **`MAIN_ADMIN`** | All branches | Unrestricted global access, branch creation/editing (`/branches`), loan approvals, staff & master data management |
| **`BRANCH_ADMIN`** | Assigned branch (read/write) + other branches (**read-only**) | Full operational edits/deletes within assigned branch; cross-branch views locked to read-only (`GET` only); `/branches` restricted |
| **`BRANCH_MANAGER`** | Assigned branch **only** | Same operational edit/delete capabilities as Branch Admin within assigned branch; cannot view or switch to other branches; `/branches` restricted |
| **`COLLECTION_STAFF`** | Assigned branch **only** | Defaults to `/groups`, `/enquiries`, and `/collections` (with offline route prefetching and outbox queue sync) |

### Core Modules & Routes
- **Dashboard (`/`)**: Executive financial overview, vault cash/bank balances, and branch portfolio KPIs (Pending, Live Overdue, Closed Overdue, Bad Debt).
- **Customers Directory (`/customers`, `/customers/:id`)**: Paginated customer directory with strict 10-digit phone validation (`validatePhone10`), KYC IDs (Aadhaar, Voter ID, Smart Card, PAN), guardian/nominee details, cycle history, **Duplicate Customer Merge** (requires full `customers` `DELETE` permission), and styled Excel export (`GET /api/customers/export`, requires `customers` `EDIT+`) with `KPI Summary` & `TOTAL` rows.
- **Groups & Routes (`/groups`, `/groups/:id`)**: Group master records mapped to weekday (`MONDAY`–`SATURDAY`) and `MONTHLY` routes (including Saturday-shifted schedules when a monthly date falls on Sunday), areas, loan cycles, and assigned collectors. Features **4-tab status filtering (`LIVE`, `OVERDUE`, `CLOSED`, `ALL`)** across single-branch and All Branches consolidated views, where `OVERDUE` is determined strictly by groups having `>= 1` unpaid open loan past its last installment date (`lastDueDate < todayStartIST`), `LIVE` covers ongoing pre-maturity groups, and `CLOSED` covers fully closed/settled/rejected groups.
- **Loan Enquiries (`/enquiries`)**: Field applicant intake, multi-member KYC verification checklists, and one-click promotion to formal loans.
- **Loans & Approvals (`/loans`, `/loans/:id`) & Reloan Eligible (`/reloan`)**: Database-backed product templates or custom amortization schedules, loan approvals, reloan eligibility tracking, and early settlement calculations with manual/negotiated interest discount support.
- **Loan Tiers (`/loan-tiers`)**: Dynamic DB-stored loan templates (`LoanTier` collection) configuring principal, interest, document charges, savings, tenure, and installment slabs (no tier is pre-selected by default when creating a new loan).
- **Daily & Weekly Collections (`/collections`) & Collection Card (`/loans/:id/collection-card`)**: Weekday/monthly route sheets (`LIVE` / `OVERDUE` / `ALL`), Principal/Interest/Savings allocation previews, full/partial/advance collections, printable receipts, `Savings Returned` / `Savings Not Returned` final-week & closure controls, `Direct to Office CA` option on `BANK_TRANSFER`, and printable **Collection Card Passbook** backed by per-branch `Branch.cardConfig` + `Settings.collectionCardTemplate`. `BANK_TRANSFER` (`CA`) collections remain pending until Manager approval of the Staff Denomination (`S1`/`S2`).
- **Overdue & Bad Debts (`/pending`)**: Delinquency tracking (`LIVE_OD`, `CLOSED_OD`, `BAD DEBTS`), customer follow-up logs, promised payment dates, collected-savings offset balances, bad debt monitoring, and filtered/sorted Excel export (`GET /api/pending/export`, `EDIT+` required) with `Branch`, IST dates/timestamps, cover status, and `TOTAL` rows.
- **Cashbook (`/cashbook`), Expenses (`/expenses`), & Transfers (`/transfers`)**: Double-entry vault cash/bank ledger (`CashTransaction` and `DailyLedgerSnapshot`), Staff Denomination `S1`/`S2` handover with pending/approved CA bracket indicators, Manager-approved CA balance updates, multi-day rollover on `vaultClosedAt`, `s2ClosedAt`, or unapproved S1/S2 (`UNAPPROVED_HANDOVER`), net handover deduction for same-day `CASH` settlement `SAVINGS RETURN REFUND` debits (`Gross - Savings Refund = Net Handover`), DB-stored alphabetically sorted `Settings.expenseCategories`, **Take to Cover Amount** (`TakeToCover` via `TakeToCoverPanel`), inter-branch transfers, and styled multi-sheet Excel export (`GET /api/cashbook/export`) with front-page route collection splits (`Yesterday After-Close / Unsubmitted`, `Today Collections`, `Direct Office CA`), Staff Handover tables, and IST collection timestamps.
- **KM Tracker (`/km-tracker`)**: Field staff daily odometer / kilometer logging, staff-wise KM approval, and staff-wise fuel allowance disbursement (`Pay & Book Expense` creating `FUEL` expense vouchers) (`/api/km-logs`).
- **Reports (`/reports`) & Master Database Inspection (`/master-data`)**: Daily/date-range, weekly, monthly, pending EMI, branch-wise, loan portfolio, expenses, and P&L statements with **ExcelJS** `.xlsx` exports matching UI metrics, active filters/sorts, IST timestamps (`Asia/Kolkata`), `Pending Collections` sheet, grouped expandable `Disbursements`, and `TOTAL` rows — plus administrative database inspection, customer merging, inline record editing, and installment schedule editing.
- **Branches (`/branches`), Staff (`/staff`), Notifications (`/notifications`), & Audit Logs (`/logs`)**: Branch & Current Account (`currentAccounts`) administration (`MAIN_ADMIN` only), staff credentials/permissions, notifications, and audit trails.

### Offline PWA, Mobile Layout & Performance
- **Mobile Safe-Area & Locked Viewport**: Uses a locked `100dvh` app shell (`fixed inset-0 md:static`), `.pt-safe` / `.pb-safe` safe-area padding in `Navbar` and `MobileBottomNav`, and theme-synchronized `theme-color` / `apple-mobile-web-app-status-bar-style` across Light and Dark themes so the top bar never slides beneath the mobile OS status/clock strip.
- **Build-Time Precache Manifest**: Vite plugin (`client/vite.config.ts`) injects all hashed JS/CSS chunks and static assets into `dist/sw.js` for offline app shell loading.
- **Offline-First Caching & Sync**: TanStack Query (`offlineFirst` mode) persists cached queries to IndexedDB (`24h` retention). For field `COLLECTION_STAFF`, all 7 weekday routes are prefetched cleanly and queued collections auto-sync via `syncOfflineOutbox` when connectivity returns.
- **API Compression**: Express middleware (`server/src/index.ts`) gzips JSON responses `>= 1024` bytes when `Accept-Encoding` supports `gzip`.

---

## 2. Architecture & Directory Layout

```text
VIGO MFI/
├── client/                  # React 19 + TypeScript + Vite 8 + Tailwind CSS v4 frontend
│   ├── public/              # PWA icons, manifest.json, sw.js, Netlify _redirects
│   └── src/
│       ├── components/      # Layout, Navbar, Sidebar, MobileBottomNav, TakeToCoverPanel, UI primitives
│       ├── context/         # AuthContext, BranchContext, PwaContext, SidebarContext, ThemeContext
│       ├── pages/           # Dashboard, Groups, GroupDetail, Collections, CollectionCard, Customers,
│       │                    # Loans, LoanTiers, Cashbook, Expenses, Transfers, Pending, Reports, MasterData, etc.
│       ├── services/        # API client (api.ts)
│       └── utils/           # Permissions, IndexedDB offline cache & outbox sync, phone/schedule helpers
├── server/                  # Node.js + Express + TypeScript + Mongoose backend
│   ├── scripts/             # Standalone operational/maintenance utilities
│   └── src/
│       ├── __tests__/       # Vitest integration & edge-case test suites (9 suites)
│       ├── config/          # env.ts, db.ts, tenantContext.ts
│       ├── middleware/      # auth.ts, roles.ts, errorHandler.ts
│       ├── models/          # AuditLog, Branch, BranchTransfer, CashTransaction, CollectionDeletionRequest,
│       │                    # Counter, Customer, DailyLedgerSnapshot, Denomination, Enquiry, Expense,
│       │                    # FollowUp, Group, Installment, KmLog, Loan, LoanTier, Notification,
│       │                    # Payment, Settings, TakeToCover, User
│       ├── routes/          # Modular REST API endpoints mounted under /api/*
│       ├── services/        # Business logic (calculator, cashbook, pending, receipt, reports, etc.)
│       └── utils/           # Date, phone validation, loan status, branch scope helpers
├── package.json             # Root workspace scripts
├── .env.example             # Server/root environment template
├── render.yaml              # Render backend deployment config
└── netlify.toml             # Netlify frontend deployment + /api proxy config
```

---

## 3. Technology Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, React Router v7, TanStack Query v5, Lucide React, Oxlint
- **Backend**: Node.js, Express 4, TypeScript, Mongoose 8, JSON Web Tokens (`jsonwebtoken`), `bcryptjs`, `exceljs`, Vitest, Supertest
- **Database**: MongoDB (`vigo_mfi` primary database + optional `MONGODB_URI_SECOND` dual-cluster routing for branch `SECONDARY_BRANCH_CODE`)

---

## 4. Local Setup & Running

### 1. Install Dependencies
```powershell
npm install
npm --prefix server install
npm --prefix client install
```

### 2. Configure Environment Variables

**Backend (`.env` in project root or `server/.env`, see `.env.example`):**
```env
PORT=5000
NODE_ENV=development
MONGODB_URI=mongodb+srv://<username>:<password>@cluster0.mongodb.net/vigo_mfi?retryWrites=true&w=majority
# Optional secondary branch URI:
MONGODB_URI_SECOND=
SECONDARY_BRANCH_CODE=XX
JWT_SECRET=your_jwt_secret_key_here
JWT_EXPIRES_IN=24h
CORS_ORIGIN=*
```

**Frontend (`client/.env`, see `client/.env.example`):**
```env
# Uses Vite dev proxy (/api -> http://127.0.0.1:5000):
VITE_API_URL=/api
```

### 3. Start Development Servers
Run backend and frontend in separate terminals from the project root:

```powershell
# Backend API (http://localhost:5000)
npm run dev:server

# Frontend Client (http://localhost:3000)
npm run dev:client
```

### 4. First-Time System Initialization
1. Open `http://localhost:3000` against an empty MongoDB database.
2. When no administrator user exists yet, `/login` automatically presents the **First-Time System Initialization** form.
3. Create your initial `MAIN_ADMIN` account (stored securely in MongoDB with bcrypt-hashed password); setup locks automatically once the first admin is created.

---

## 5. Available Scripts & Testing

From the root directory (`package.json`):

| Command | Description |
| --- | --- |
| `npm run dev:server` | Start Express API with `ts-node-dev` hot reload on port `5000` |
| `npm run dev:client` | Start Vite dev server on port `3000` (proxies `/api` to `127.0.0.1:5000`) |
| `npm run build:server` | Compile TypeScript backend to `server/dist/` (`tsc`) |
| `npm run build:client` | Typecheck (`tsc -b`) and build Vite PWA bundle to `client/dist/` |
| `npm run build` | Build both server and client for production |
| `npm start` | Start compiled production server (`node server/dist/index.js`) |
| `npm test` | Run all backend Vitest suites (`vitest run` in `server/`) |

Backend Vitest suites (`server/src/__tests__/`):
- `groups_4tabs.test.ts`, `monthly_sunday_to_saturday.test.ts`, `workflow.test.ts`, `features.test.ts`, `full_system.test.ts`, `batch19_changes.test.ts`, `edge_cases_100.test.ts`, `edge_cases_260.test.ts`, `post_commit_250.test.ts`

```powershell
# Run full backend test suite sequentially (MongoMemoryServer — 9 suites, 662 tests)
cd server && npx vitest run --no-file-parallelism

# Frontend linting
npm --prefix client run lint
```

---

## 6. Deployment

- **Backend (Render — `render.yaml`)**: Node web service rooted at `server/` (`npm install && npm run build` -> `npm start`), with `MONGODB_URI` and `JWT_SECRET` supplied in Render environment variables.
- **Frontend (Netlify — `netlify.toml`)**: Builds `client/dist` via `npm --prefix server ci --include=dev && npm --prefix client ci --include=dev && npm run build`, rewrites `/api/*` to the backend API, and falls back to `/index.html` for client-side routing.
