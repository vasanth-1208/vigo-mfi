# VIGO Micro Finance Management System (MFI Core Banking)

A full-stack, multi-branch microfinance core management system built with **React 19**, **TypeScript**, **Express**, and **MongoDB**, designed to run branch operations, weekday route collections, loan ledgers, cashbook accounting, delinquency follow-ups, and Excel reporting in one unified offline-capable web application (PWA).

---

## 1. Key Capabilities

### Role-Based Access & Multi-Branch Isolation
Access control is enforced across both API middleware (`server/src/middleware/roles.ts`) and UI routing (`client/src/utils/permissions.ts`) with optional per-user `allowedPages` customization:

| Role | Branch Visibility | Permissions |
| --- | --- | --- |
| **`MAIN_ADMIN`** | All branches | Unrestricted global access, branch creation/editing (`/branches`), loan approvals, staff management |
| **`BRANCH_ADMIN`** | Assigned branch (read/write) + other branches (**read-only**) | Full operational edits/deletes within assigned branch; cross-branch views locked to read-only (`GET` only); `/branches` restricted |
| **`BRANCH_MANAGER`** | Assigned branch **only** | Same operational edit/delete capabilities as Branch Admin within assigned branch; cannot view or switch to other branches; `/branches` restricted |
| **`COLLECTION_STAFF`** | Assigned branch **only** | Defaults to `/groups`, `/enquiries`, and `/collections` (with offline route prefetching and outbox queue sync) |

### Core Modules & Routes
- **Dashboard (`/`)**: Executive financial overview, vault cash/bank balances, and branch portfolio KPIs.
- **Customers Directory (`/customers`, `/customers/:id`)**: Unique borrower records, KYC IDs (Aadhaar, Voter ID, Smart Card, PAN), nominee details, and cycle history.
- **Groups & Routes (`/groups`, `/groups/:id`)**: Group master records mapped to weekday routes (`MONDAY`–`SUNDAY`), areas, loan cycles, and assigned collectors.
- **Loan Enquiries (`/enquiries`)**: Field applicant intake, multi-member KYC verification checklists, and one-click promotion to formal loans.
- **Loans & Approvals (`/loans`, `/loans/:id`)**: Database-backed product templates or custom amortization schedules, loan approvals, and early settlement calculations with manual/negotiated interest discount support.
- **Loan Tiers (`/loan-tiers`)**: Database-stored loan templates (`LoanTier` collection) configuring principal, interest, document charges, savings, tenure, and installment slabs (no tier is pre-selected by default when creating a new loan).
- **Daily & Weekly Collections (`/collections`)**: Weekday route sheets, database-driven Principal/Interest/Savings allocation previews, full/partial/advance collections, staff handover denominations, and printable receipts.
- **Overdue & Bad Debts (`/pending`)**: Delinquency tracking, customer follow-up logs, promised payment dates, collected-savings offset balances, and bad debt monitoring.
- **Cashbook (`/cashbook`), Expenses (`/expenses`), & Transfers (`/transfers`)**: Double-entry vault cash/bank ledger (`CashTransaction` and `DailyLedgerSnapshot`), database-stored alphabetically sorted expense categories (`Settings.expenseCategories` with create/remove support), expense vouchers, and inter-branch cash/bank transfers.
- **Reports (`/reports`) & Master Database Inspection (`/master-data`)**: Daily, weekly, monthly, pending, and P&L statements with Excel (`xlsx` / `exceljs`) export, plus administrative inspection, customer deduplication/merging, inline record editing, and installment schedule editing.
- **Branches (`/branches`) & Staff (`/staff`)**: Branch configuration (`MAIN_ADMIN` only) and staff credential/permission administration.

### Offline PWA & Performance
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
│       ├── components/      # Layout, navigation, report tables, UI primitives
│       ├── context/         # AuthContext, BranchContext, PwaContext, SidebarContext, ThemeContext
│       ├── pages/           # Feature pages (Dashboard, Collections, Loans, Cashbook, MasterData, etc.)
│       ├── services/        # API client (api.ts)
│       └── utils/           # Permissions, IndexedDB offline cache & outbox sync, helpers
├── server/                  # Node.js + Express + TypeScript + Mongoose backend
│   ├── scripts/             # Standalone operational/maintenance utilities
│   └── src/
│       ├── config/          # env.ts, db.ts, tenantContext.ts
│       ├── middleware/      # auth.ts, roles.ts, errorHandler.ts
│       ├── models/          # Branch, BranchTransfer, CashTransaction, Counter, Customer,
│       │                    # DailyLedgerSnapshot, Denomination, Enquiry, Expense, FollowUp,
│       │                    # Group, Installment, Loan, LoanTier, Payment, Settings, User
│       ├── routes/          # Modular REST API endpoints mounted under /api/*
│       ├── services/        # Business logic (calculator, cashbook, pending, receipt, reports, etc.)
│       └── utils/           # Helper utilities
├── package.json             # Root workspace scripts
├── .env.example             # Server/root environment template
├── render.yaml              # Render backend deployment config
└── netlify.toml             # Netlify frontend deployment + /api proxy config
```

---

## 3. Technology Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, React Router v7, TanStack Query v5, Lucide React, Oxlint
- **Backend**: Node.js, Express 4, TypeScript, Mongoose 8, JSON Web Tokens (`jsonwebtoken`), `bcryptjs`, `exceljs`, `xlsx`, Vitest
- **Database**: MongoDB (`vigo_mfi` primary database + optional `MONGODB_URI_SECOND` dual-cluster routing for branch `XX`)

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

## 5. Available Scripts

From the root directory (`package.json`):

| Command | Description |
| --- | --- |
| `npm run dev:server` | Start Express API with `ts-node-dev` hot reload on port `5000` |
| `npm run dev:client` | Start Vite dev server on port `3000` (proxies `/api` to `127.0.0.1:5000`) |
| `npm run build:server` | Compile TypeScript backend to `server/dist/` (`tsc`) |
| `npm run build:client` | Typecheck (`tsc -b`) and build Vite PWA bundle to `client/dist/` |
| `npm run build` | Build both server and client for production |
| `npm start` | Start compiled production server (`node server/dist/index.js`) |
| `npm test` | Run backend Vitest suite (`vitest run` in `server/`) |

Frontend linting (`client/`):
```powershell
npm --prefix client run lint
```

---

## 6. Deployment

- **Backend (Render — `render.yaml`)**: Node web service rooted at `server/` (`npm install && npm run build` -> `npm start`), with `MONGODB_URI` and `JWT_SECRET` supplied in Render environment variables.
- **Frontend (Netlify — `netlify.toml`)**: Builds `client/dist` via `npm --prefix server ci --include=dev && npm --prefix client ci --include=dev && npm run build`, rewrites `/api/*` to the backend API, and falls back to `/index.html` for client-side routing.
