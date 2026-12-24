/**
 * Persistent IndexedDB Storage Engine for VIGO MFI Offline-First PWA
 *
 * Stores:
 *  1. queryCache    - Persisted React Query GET responses (routes, branches, staff, etc.) for 0ms loads & offline viewing
 *  2. offlineOutbox - Transactional queue for COLLECTION_STAFF offline cash collections (idempotent UUID keyed)
 *  3. offlineAuth   - Salted PBKDF2-SHA256 local login verifier for users who already logged in online on this device
 *  4. meta          - Sync timestamps and device metadata
 */

const DB_NAME = 'vigo_mfi_offline_v1';
const DB_VERSION = 1;

export interface CachedQueryRecord {
  key: string;
  queryKey: readonly unknown[];
  data: any;
  dataUpdatedAt: number;
}

export interface OfflineCollectionItem {
  clientMutationId: string;
  userId: string;
  userName: string;
  branchId: string;
  groupId: string;
  groupName: string;
  loanId: string;
  loanNumber: string;
  customerId?: string;
  customerName: string;
  installmentId?: string;
  installmentNumber?: number;
  expectedInstallmentBalance?: number;
  amount: number;
  paymentMethod: 'CASH';
  weekday: string;
  collectionDate: string; // YYYY-MM-DD
  actionType: 'COLLECT' | 'ADVANCE';
  remarks: string;
  recordedAtClient: number;
  syncedSnapshotAt: number;
  status: 'PENDING' | 'SYNCING' | 'CONFLICT' | 'FAILED';
  forceApplyNextInstallment?: boolean;
  targetInstallmentOnly?: boolean;
  collectionLocation?: {
    lat: number;
    lng: number;
    accuracy?: number;
    capturedAt?: string;
    isCachedFallback?: boolean;
  };
  conflictReason?: string;
  conflictMessage?: string;
  existingPaymentInfo?: {
    receiptNumber?: string;
    amount?: number;
    paidAt?: string;
    collectorName?: string;
  };
}

export interface OfflineAuthRecord {
  username: string;
  saltHex: string;
  passwordHashHex: string;
  token: string;
  user: any;
  savedAt: number;
  tokenExpMs: number;
}

export const OUTBOX_CHANGED_EVENT = 'vigo-outbox-changed';
export const PREFETCH_UPDATED_EVENT = 'vigo-prefetch-updated';

export function emitOutboxChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OUTBOX_CHANGED_EVENT));
  }
}

export function emitPrefetchUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PREFETCH_UPDATED_EVENT));
  }
}

export function generateClientMutationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'mut-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 11);
}

const MIN_CLIENT_TOKEN_VERSION = 2;

export function parseJwtPayload(token: string | null): any | null {
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch {
    return null;
  }
}

export function parseJwtExpiryMs(token: string | null): number | null {
  const payload = parseJwtPayload(token);
  if (payload && typeof payload.exp === 'number') {
    return payload.exp * 1000;
  }
  return null;
}

export function isJwtLocallyValid(token: string | null): boolean {
  if (!token) return false;
  const payload = parseJwtPayload(token);
  if (!payload || typeof payload.exp !== 'number') return false;
  if (typeof payload.tv !== 'number' || payload.tv < MIN_CLIENT_TOKEN_VERSION) return false;
  // Allow tiny 10s clock skew buffer
  return Date.now() < payload.exp * 1000 - 10_000;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openOfflineDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('queryCache')) {
          db.createObjectStore('queryCache', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('offlineOutbox')) {
          const outboxStore = db.createObjectStore('offlineOutbox', { keyPath: 'clientMutationId' });
          outboxStore.createIndex('userId', 'userId', { unique: false });
          outboxStore.createIndex('branchId', 'branchId', { unique: false });
        }
        if (!db.objectStoreNames.contains('offlineAuth')) {
          db.createObjectStore('offlineAuth', { keyPath: 'username' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('Failed to open IndexedDB'));
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

async function idbRun<T>(
  storeName: 'queryCache' | 'offlineOutbox' | 'offlineAuth' | 'meta',
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openOfflineDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = op(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ---------- 1. QUERY CACHE OPERATIONS ----------

export async function saveQueryCacheEntry(entry: CachedQueryRecord): Promise<void> {
  try {
    await idbRun('queryCache', 'readwrite', (store) => store.put(entry));
  } catch (err) {
    console.warn('IndexedDB queryCache save skipped:', err);
  }
}

export async function getAllQueryCacheEntries(): Promise<CachedQueryRecord[]> {
  try {
    return (await idbRun('queryCache', 'readonly', (store) => store.getAll())) || [];
  } catch {
    return [];
  }
}

export async function getQueryCacheEntry(key: string): Promise<CachedQueryRecord | undefined> {
  try {
    return await idbRun('queryCache', 'readonly', (store) => store.get(key));
  } catch {
    return undefined;
  }
}

export async function clearQueryCacheStore(): Promise<void> {
  try {
    await idbRun('queryCache', 'readwrite', (store) => store.clear());
  } catch {
    // ignore
  }
}

// ---------- 2. OFFLINE OUTBOX OPERATIONS ----------

export async function addToOutbox(item: OfflineCollectionItem): Promise<void> {
  await idbRun('offlineOutbox', 'readwrite', (store) => store.put(item));
  emitOutboxChanged();
}

export async function addManyToOutbox(items: OfflineCollectionItem[]): Promise<void> {
  if (items.length === 0) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('offlineOutbox', 'readwrite');
    const store = tx.objectStore('offlineOutbox');
    for (const item of items) {
      store.put(item);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  emitOutboxChanged();
}

export async function getOutboxItems(userId?: string, branchId?: string): Promise<OfflineCollectionItem[]> {
  try {
    const all = ((await idbRun('offlineOutbox', 'readonly', (store) => store.getAll())) || []) as OfflineCollectionItem[];
    return all
      .filter((item) => {
        if (userId && item.userId !== userId) return false;
        if (branchId && item.branchId !== branchId) return false;
        return true;
      })
      .sort((a, b) => a.recordedAtClient - b.recordedAtClient);
  } catch {
    return [];
  }
}

export async function updateOutboxItem(
  clientMutationId: string,
  patch: Partial<OfflineCollectionItem>
): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('offlineOutbox', 'readwrite');
    const store = tx.objectStore('offlineOutbox');
    const getReq = store.get(clientMutationId);
    getReq.onsuccess = () => {
      if (getReq.result) {
        store.put({ ...getReq.result, ...patch });
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  emitOutboxChanged();
}

export async function removeOutboxItem(clientMutationId: string): Promise<void> {
  await idbRun('offlineOutbox', 'readwrite', (store) => store.delete(clientMutationId));
  emitOutboxChanged();
}

// ---------- 3. OFFLINE CREDENTIAL VERIFIER (WEB CRYPTO PBKDF2-SHA256) ----------

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

async function derivePasswordHashHex(password: string, salt: Uint8Array): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as unknown as BufferSource,
      iterations: 100_000,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  );
  return toHex(new Uint8Array(bits));
}

export async function saveOfflineAuthCredential(
  username: string,
  password: string,
  token: string,
  user: any
): Promise<void> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return;
  try {
    const cleanUsername = username.trim().toLowerCase();
    const salt = new Uint8Array(16);
    crypto.getRandomValues(salt);
    const passwordHashHex = await derivePasswordHashHex(password, salt);
    const record: OfflineAuthRecord = {
      username: cleanUsername,
      saltHex: toHex(salt),
      passwordHashHex,
      token,
      user,
      savedAt: Date.now(),
      tokenExpMs: parseJwtExpiryMs(token) || Date.now() + 7 * 24 * 60 * 60 * 1000
    };
    await idbRun('offlineAuth', 'readwrite', (store) => store.put(record));
  } catch (err) {
    console.warn('Could not save offline auth verifier:', err);
  }
}

export async function verifyOfflineLogin(
  username: string,
  password: string
): Promise<{ success: boolean; token?: string; user?: any; message?: string }> {
  try {
    const cleanUsername = username.trim().toLowerCase();
    const record = (await idbRun('offlineAuth', 'readonly', (store) => store.get(cleanUsername))) as OfflineAuthRecord | undefined;
    if (!record) {
      return {
        success: false,
        message: 'You are offline. First-time login on this device requires an internet connection.'
      };
    }

    if (typeof crypto === 'undefined' || !crypto.subtle) {
      return {
        success: false,
        message: 'Offline credential verification is unavailable in this browser context.'
      };
    }

    const salt = fromHex(record.saltHex);
    const candidateHash = await derivePasswordHashHex(password, salt);
    if (candidateHash !== record.passwordHashHex) {
      return { success: false, message: 'Invalid username or password (offline verification).' };
    }

    if (!isJwtLocallyValid(record.token)) {
      return {
        success: false,
        message: 'Your 7-day offline session has expired. Connect to internet once to sign in and refresh your session.'
      };
    }

    return {
      success: true,
      token: record.token,
      user: record.user
    };
  } catch (err: any) {
    return { success: false, message: err?.message || 'Offline login check failed' };
  }
}

export async function refreshOfflineAuthSnapshot(username: string, token: string, user: any): Promise<void> {
  try {
    const cleanUsername = username.trim().toLowerCase();
    const record = (await idbRun('offlineAuth', 'readonly', (store) => store.get(cleanUsername))) as OfflineAuthRecord | undefined;
    if (record) {
      record.token = token;
      record.user = user;
      record.savedAt = Date.now();
      record.tokenExpMs = parseJwtExpiryMs(token) || record.tokenExpMs;
      await idbRun('offlineAuth', 'readwrite', (store) => store.put(record));
    }
  } catch {
    // ignore
  }
}

// ---------- 4. META STORE OPERATIONS ----------

export async function setOfflineMeta(key: string, value: any): Promise<void> {
  try {
    await idbRun('meta', 'readwrite', (store) => store.put({ key, value, updatedAt: Date.now() }));
  } catch {
    // ignore
  }
}

export async function getOfflineMeta<T = any>(key: string): Promise<{ value: T; updatedAt: number } | undefined> {
  try {
    return await idbRun('meta', 'readonly', (store) => store.get(key));
  } catch {
    return undefined;
  }
}
