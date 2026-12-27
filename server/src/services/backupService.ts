import mongoose from 'mongoose';
import { Branch } from '../models/Branch';
import { Settings } from '../models/Settings';
import { connectBranchDedicatedDb } from '../config/db';
import { getConnectionForBranch, hasDedicatedConnection, withPrimary } from '../config/tenantContext';
import { buildZipBuffer, ZipInputEntry } from '../utils/zipBuilder';

export type BackupScope = 'ALL' | 'BRANCH';

const REDACTED_KEYS = new Set([
  'passwordHash',
  'password',
  'mongoUriEncrypted',
  'mongoUri',
  'tokenVersion',
  'activeSessionToken',
  'pendingPasswordChange'
]);

const SANITIZE_COLLECTIONS = new Set([
  'users',
  'branches',
  'deletedrecords',
  'auditlogs',
  'authsecuritylogs'
]);

const GLOBAL_ONLY_PRIMARY_COLLECTIONS = new Set([
  'branches',
  'users',
  'loantiers',
  'settings',
  'branchtransfers',
  'authsecuritylogs'
]);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeValue(val: any, keyName?: string): any {
  if (val === null || val === undefined) return val;
  if (val instanceof Date || mongoose.Types.ObjectId.isValid(val) && typeof val === 'object' && val._bsontype === 'ObjectId') {
    return val;
  }
  if (Buffer.isBuffer(val)) return val.toString('base64');
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeValue(item));
  }
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    const isBranchObj =
      keyName === 'branches' ||
      ('code' in val && 'dbMode' in val);
    for (const [k, v] of Object.entries(val)) {
      if (REDACTED_KEYS.has(k)) continue;
      out[k] = sanitizeValue(v, k);
    }
    if (isBranchObj && 'dbMode' in val) {
      out.hasDedicatedDb = val.dbMode === 'DEDICATED';
    }
    return out;
  }
  return val;
}

async function listNonSystemCollections(db: any): Promise<string[]> {
  const cols = await db.listCollections().toArray();
  return cols
    .map((c: any) => String(c.name || ''))
    .filter((name: string) => Boolean(name) && !name.startsWith('system.') && name !== 'backuptickets')
    .sort((a: string, b: string) => a.localeCompare(b));
}

async function exportCollectionDocs(
  db: any,
  colName: string,
  filter: Record<string, any> = {}
): Promise<any[]> {
  const rawDocs = await db
    .collection(colName)
    .find(filter)
    .sort({ _id: 1 })
    .toArray();
  if (!SANITIZE_COLLECTIONS.has(colName)) {
    return rawDocs;
  }
  return rawDocs.map((d: any) => sanitizeValue(d, colName));
}

function formatIstStamp(d: Date): { fileStamp: string; readableIst: string } {
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mi = String(ist.getUTCMinutes()).padStart(2, '0');
  const ss = String(ist.getUTCSeconds()).padStart(2, '0');
  return {
    fileStamp: `${yyyy}-${mm}-${dd}_${hh}${mi}_IST`,
    readableIst: `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss} IST`
  };
}

export function buildBackupFileName(scope: BackupScope, branchCode: string, date: Date = new Date()): string {
  const { fileStamp } = formatIstStamp(date);
  const scopeSlug = scope === 'BRANCH' ? String(branchCode || 'BRANCH').toUpperCase() : 'ALL_BRANCHES';
  return `VIGO_${scopeSlug}_DB_Backup_${fileStamp}.zip`;
}

async function resolveBranchConnection(branch: any): Promise<mongoose.Connection> {
  const bId = String(branch._id);
  if (branch.dbMode === 'DEDICATED') {
    if (hasDedicatedConnection(bId)) {
      return getConnectionForBranch(bId);
    }
    const conn = await connectBranchDedicatedDb({
      _id: bId,
      code: branch.code,
      mongoUriEncrypted: branch.mongoUriEncrypted
    });
    if (!conn || !conn.db) {
      throw new Error(`Dedicated database for branch "${branch.name} (${branch.code})" is unreachable.`);
    }
    return conn;
  }
  if (!mongoose.connection?.db) {
    throw new Error('Primary MongoDB connection is not ready.');
  }
  return mongoose.connection;
}

export interface BackupArchiveResult {
  zipBuffer: Buffer;
  fileName: string;
  scope: BackupScope;
  branchCode: string;
  branchName: string;
  totalDocs: number;
  totalFiles: number;
  sizeBytes: number;
  exportedAt: Date;
}

export async function createDatabaseBackupArchive(opts: {
  scope: BackupScope;
  branchId?: string;
  branchCode?: string;
  actor: { username: string; name: string; role: string };
}): Promise<BackupArchiveResult> {
  const now = new Date();
  const { fileStamp, readableIst } = formatIstStamp(now);
  const primaryDb = mongoose.connection?.db;
  if (!primaryDb) {
    throw new Error('Primary database connection is not ready.');
  }

  const allBranches = await withPrimary(() =>
    Branch.find({}).select('+mongoUriEncrypted').sort({ code: 1 }).lean()
  );
  const orgSettings = await withPrimary(() => Settings.findOne({ branchId: null }).lean());
  const companyName = String((orgSettings as any)?.companyName || 'VIGO Micro Finance').trim();

  const entries: ZipInputEntry[] = [];
  const fileManifest: Array<{ path: string; documents: number; rawBytes: number }> = [];
  let totalDocs = 0;

  const pushJsonFile = (filePath: string, data: any, docCount: number) => {
    const jsonBuf = Buffer.from(JSON.stringify(data), 'utf8');
    entries.push({ name: filePath, data: jsonBuf, date: now });
    fileManifest.push({ path: filePath, documents: docCount, rawBytes: jsonBuf.length });
    totalDocs += docCount;
  };

  let resolvedBranchCode = '';
  let resolvedBranchName = '';

  if (opts.scope === 'BRANCH') {
    const cleanBranchId = String(opts.branchId || '').trim();
    const cleanBranchCode = String(opts.branchCode || '').trim().toUpperCase();
    const targetBranch = (allBranches as any[]).find(
      (b) =>
        (cleanBranchId && String(b._id) === cleanBranchId) ||
        (cleanBranchCode && String(b.code || '').toUpperCase() === cleanBranchCode)
    );
    if (!targetBranch) {
      const err: any = new Error('Selected branch was not found.');
      err.statusCode = 404;
      throw err;
    }

    const bCode = String(targetBranch.code || 'BRANCH').toUpperCase();
    resolvedBranchCode = bCode;
    resolvedBranchName = String(targetBranch.name || bCode);

    const branchConn = await resolveBranchConnection(targetBranch);
    const branchDb = branchConn.db!;
    const isDedicated = branchConn !== mongoose.connection;

    // Export sanitized branch metadata, assigned users, applicable loan tiers, and branch transfers
    const [branchUsers, loanTiers, branchTransfers] = await Promise.all([
      exportCollectionDocs(primaryDb, 'users', {
        $or: [{ branchId: targetBranch._id }, { branchId: null, role: 'MAIN_ADMIN' }]
      }),
      exportCollectionDocs(primaryDb, 'loantiers', {
        $or: [{ branchId: targetBranch._id }, { branchId: null }]
      }),
      exportCollectionDocs(primaryDb, 'branchtransfers', {
        $or: [
          { branchId: targetBranch._id },
          { fromBranchId: targetBranch._id },
          { toBranchId: targetBranch._id },
          { sourceBranchId: targetBranch._id },
          { destinationBranchId: targetBranch._id }
        ]
      })
    ]);

    pushJsonFile(
      `${bCode}/_branch_meta.json`,
      {
        branch: sanitizeValue(targetBranch, 'branches'),
        users: branchUsers,
        loanTiers,
        branchTransfers
      },
      1 + branchUsers.length + loanTiers.length + branchTransfers.length
    );

    const cols = await listNonSystemCollections(branchDb);
    const counterPattern = new RegExp(`(_${escapeRegex(bCode)}|_${escapeRegex(String(targetBranch._id))})(?:$|_)`, 'i');

    const colResults = await Promise.all(
      cols
        .filter((colName) => isDedicated || !GLOBAL_ONLY_PRIMARY_COLLECTIONS.has(colName))
        .map(async (colName) => {
          const filter = !isDedicated
            ? colName === 'counters'
              ? { _id: { $regex: counterPattern } }
              : { branchId: targetBranch._id }
            : {};
          const docs = await exportCollectionDocs(branchDb, colName, filter);
          return { colName, docs };
        })
    );
    for (const { colName, docs } of colResults) {
      pushJsonFile(`${bCode}/${colName}.json`, docs, docs.length);
    }
  } else {
    // Full multi-DB export across shared Primary collections + every Branch (Primary & Dedicated)
    const primaryCols = await listNonSystemCollections(primaryDb);
    const activeBranchIds = (allBranches as any[]).map((b) => b._id);

    // 1. Export global collections in _shared/ (parallelized)
    const sharedResults = await Promise.all(
      primaryCols.map(async (colName) => {
        if (GLOBAL_ONLY_PRIMARY_COLLECTIONS.has(colName) || colName === 'counters') {
          const docs = await exportCollectionDocs(primaryDb, colName, {});
          return { filePath: `_shared/${colName}.json`, docs };
        }
        const unscopedDocs = await exportCollectionDocs(primaryDb, colName, {
          branchId: { $nin: activeBranchIds }
        });
        return unscopedDocs.length > 0
          ? { filePath: `_shared/unscoped_${colName}.json`, docs: unscopedDocs }
          : null;
      })
    );
    for (const item of sharedResults) {
      if (item) pushJsonFile(item.filePath, item.docs, item.docs.length);
    }

    // 2. Export every branch's full isolated dataset into <BRANCH_CODE>/
    for (const branch of allBranches as any[]) {
      const bCode = String(branch.code || String(branch._id)).toUpperCase();
      const branchConn = await resolveBranchConnection(branch);
      const branchDb = branchConn.db!;
      const isDedicated = branchConn !== mongoose.connection;

      pushJsonFile(`${bCode}/_branch_meta.json`, { branch: sanitizeValue(branch, 'branches') }, 1);

      const cols = await listNonSystemCollections(branchDb);
      const counterPattern = new RegExp(`(_${escapeRegex(bCode)}|_${escapeRegex(String(branch._id))})(?:$|_)`, 'i');

      const colResults = await Promise.all(
        cols
          .filter((colName) => isDedicated || !GLOBAL_ONLY_PRIMARY_COLLECTIONS.has(colName))
          .map(async (colName) => {
            const filter = !isDedicated
              ? colName === 'counters'
                ? { _id: { $regex: counterPattern } }
                : { branchId: branch._id }
              : {};
            const docs = await exportCollectionDocs(branchDb, colName, filter);
            return { colName, docs };
          })
      );
      for (const { colName, docs } of colResults) {
        pushJsonFile(`${bCode}/${colName}.json`, docs, docs.length);
      }
    }
  }

  const manifest = {
    companyName,
    version: 1,
    scope: opts.scope,
    branchCode: opts.scope === 'BRANCH' ? resolvedBranchCode : 'ALL',
    branchName: opts.scope === 'BRANCH' ? resolvedBranchName : 'All Branches',
    exportedAtUtc: now.toISOString(),
    exportedAtIst: readableIst,
    exportedBy: {
      username: opts.actor.username,
      name: opts.actor.name,
      role: opts.actor.role
    },
    securityNote: 'Credentials (passwordHash, tokenVersion, activeSessionToken, mongoUriEncrypted) are redacted from backup files.',
    totalFiles: fileManifest.length + 1,
    totalDocuments: totalDocs,
    files: fileManifest
  };

  entries.unshift({
    name: '_manifest.json',
    data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
    date: now
  });

  const zipBuffer = buildZipBuffer(entries);
  const fileName = buildBackupFileName(opts.scope, resolvedBranchCode, now);

  return {
    zipBuffer,
    fileName,
    scope: opts.scope,
    branchCode: opts.scope === 'BRANCH' ? resolvedBranchCode : 'ALL',
    branchName: opts.scope === 'BRANCH' ? resolvedBranchName : 'All Branches',
    totalDocs,
    totalFiles: entries.length,
    sizeBytes: zipBuffer.length,
    exportedAt: now
  };
}
