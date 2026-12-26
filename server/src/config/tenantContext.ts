import { AsyncLocalStorage } from 'async_hooks';
import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';

export interface TenantStore {
  branchId: string;
  isDedicated?: boolean;
  connection?: mongoose.Connection | null;
}

export const tenantContext = new AsyncLocalStorage<TenantStore>();

const knownSchemas = new Map<string, mongoose.Schema>();

interface RegisteredBranchEntry {
  branchId: string;
  conn: mongoose.Connection;
  aliases: Set<string>;
}

const dynamicBranchById = new Map<string, RegisteredBranchEntry>();
const dynamicConnByLookup = new Map<string, RegisteredBranchEntry>();

function syncSchemaToConn(conn: mongoose.Connection | null, modelName: string, schema: mongoose.Schema) {
  if (!conn || conn.models[modelName]) return;
  try {
    conn.model(modelName, schema);
  } catch {}
}

export function registerTenantSchema(modelName: string, schema: mongoose.Schema) {
  knownSchemas.set(modelName, schema);
  for (const entry of dynamicBranchById.values()) {
    syncSchemaToConn(entry.conn, modelName, schema);
  }
}

export function syncAllSchemasToConnection(conn: mongoose.Connection | null) {
  if (!conn) return;
  // 1. Sync from knownSchemas
  for (const [name, schema] of knownSchemas.entries()) {
    syncSchemaToConn(conn, name, schema);
  }
  // 2. Sync from default mongoose.models (captures Branch, User, Settings, etc.)
  for (const [name, model] of Object.entries(mongoose.models)) {
    syncSchemaToConn(conn, name, model.schema);
  }
}

export function registerBranchConnection(
  branchId: string,
  conn: mongoose.Connection,
  aliases: string[] = []
): void {
  const cleanId = String(branchId || '').trim();
  if (!cleanId || !conn) return;

  unregisterBranchConnection(cleanId);

  const aliasSet = new Set<string>([cleanId]);
  for (const alias of aliases) {
    const cleanAlias = String(alias || '').trim();
    if (cleanAlias) {
      aliasSet.add(cleanAlias);
      aliasSet.add(cleanAlias.toUpperCase());
    }
  }

  const entry: RegisteredBranchEntry = { branchId: cleanId, conn, aliases: aliasSet };
  dynamicBranchById.set(cleanId, entry);
  for (const key of aliasSet) {
    dynamicConnByLookup.set(key, entry);
  }
  syncAllSchemasToConnection(conn);
}

export function unregisterBranchConnection(branchId: string): mongoose.Connection | null {
  const cleanId = String(branchId || '').trim();
  if (!cleanId) return null;
  const existing = dynamicBranchById.get(cleanId);
  if (!existing) return null;
  dynamicBranchById.delete(cleanId);
  for (const key of existing.aliases) {
    if (dynamicConnByLookup.get(key) === existing) {
      dynamicConnByLookup.delete(key);
    }
  }
  return existing.conn;
}

export function getRegisteredBranchConnections(): Array<{ branchId: string; conn: mongoose.Connection }> {
  return Array.from(dynamicBranchById.values()).map((e) => ({ branchId: e.branchId, conn: e.conn }));
}

export function clearDynamicBranchConnections(): mongoose.Connection[] {
  const conns: mongoose.Connection[] = [];
  for (const entry of dynamicBranchById.values()) {
    conns.push(entry.conn);
  }
  dynamicBranchById.clear();
  dynamicConnByLookup.clear();
  return conns;
}

function resolveDedicatedConnection(branchIdOrCode: string): mongoose.Connection | null {
  const raw = String(branchIdOrCode || '').trim();
  if (!raw || raw.toUpperCase() === 'PRIMARY') return null;
  const dyn = dynamicConnByLookup.get(raw) || dynamicConnByLookup.get(raw.toUpperCase());
  return dyn ? dyn.conn : null;
}

export function hasDedicatedConnection(branchIdOrCode?: string): boolean {
  return resolveDedicatedConnection(String(branchIdOrCode || '')) !== null;
}

export function getConnectionForBranch(branchIdOrCode?: string): mongoose.Connection {
  return resolveDedicatedConnection(String(branchIdOrCode || '')) || mongoose.connection;
}

export function getAllTenantTargets(): Array<{ key: string; conn: mongoose.Connection; isPrimary: boolean }> {
  const targets: Array<{ key: string; conn: mongoose.Connection; isPrimary: boolean }> = [
    { key: 'PRIMARY', conn: mongoose.connection, isPrimary: true }
  ];
  const seen = new Set<mongoose.Connection>([mongoose.connection]);

  for (const entry of dynamicBranchById.values()) {
    if (!seen.has(entry.conn)) {
      seen.add(entry.conn);
      targets.push({ key: entry.branchId, conn: entry.conn, isPrimary: false });
    }
  }

  return targets;
}

export function updateTenantContext(branchIdOrCode: string): void {
  const store = tenantContext.getStore();
  if (store) {
    const conn = resolveDedicatedConnection(branchIdOrCode);
    store.branchId = branchIdOrCode;
    store.connection = conn;
    store.isDedicated = Boolean(conn);
  }
}

/**
 * Run an async callback explicitly scoped to the Primary MongoDB cluster.
 */
export async function withPrimary<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ branchId: 'PRIMARY', isDedicated: false, connection: null }, fn);
}

/**
 * Run an async callback within a branch tenant context (routes to that branch's dedicated MongoDB if configured, otherwise Primary).
 */
export async function withTenant<T>(branchIdOrCode: string, fn: () => Promise<T>): Promise<T> {
  const conn = resolveDedicatedConnection(branchIdOrCode);
  if (conn) {
    syncAllSchemasToConnection(conn);
  }
  return tenantContext.run({ branchId: branchIdOrCode, isDedicated: Boolean(conn), connection: conn }, fn);
}

/**
 * Express middleware that extracts active branch context from headers, query params, body, or user session.
 * Automatically scopes all model operations within the request lifecycle to either Primary or that branch's Dedicated MongoDB.
 */
export function tenantMiddleware(req: Request, _res: Response, next: NextFunction) {
  const branchHeader = (req.headers['x-branch-id'] || req.headers['x-branch-code'] || '') as string;
  const branchQuery = (req.query.branchId || '') as string;
  const branchBody = (req.body?.branchId || '') as string;
  const userBranch = (req as any).user?.branchId ? String((req as any).user.branchId) : '';

  const branchParam = String(branchHeader || branchQuery || branchBody || userBranch || '').trim();
  const conn = resolveDedicatedConnection(branchParam);

  if (conn) {
    syncAllSchemasToConnection(conn);
  }

  tenantContext.run({ branchId: branchParam, isDedicated: Boolean(conn), connection: conn }, () => {
    next();
  });
}

function getActiveModelForStore<M extends mongoose.Model<any>>(
  modelName: string,
  defaultModel: M,
  store?: TenantStore
): M | null {
  const targetConn = store?.connection || null;
  if (!targetConn || targetConn === mongoose.connection) return null;
  let tenantModel = targetConn.models[modelName];
  if (!tenantModel) {
    try {
      tenantModel = targetConn.model(modelName, defaultModel.schema);
    } catch {
      tenantModel = targetConn.models[modelName] || (defaultModel as any);
    }
  }
  return tenantModel as M;
}

/**
 * Creates a transparent tenant-aware Mongoose model.
 * Routes calls to the active branch's dedicated connection when configured, otherwise primary mongoose.connection.
 */
export function createTenantModel<M extends mongoose.Model<any>>(
  modelName: string,
  defaultModel: M
): M {
  registerTenantSchema(modelName, defaultModel.schema);
  return new Proxy(defaultModel, {
    get(target, prop, receiver) {
      const tenantModel = getActiveModelForStore(modelName, target, tenantContext.getStore());
      if (tenantModel) {
        const value = Reflect.get(tenantModel, prop, tenantModel);
        if (typeof value === 'function') {
          return value.bind(tenantModel);
        }
        return value;
      }
      const value = Reflect.get(target, prop, receiver);
      if (typeof value === 'function') {
        return value.bind(target);
      }
      return value;
    },
    construct(target, args) {
      const tenantModel = getActiveModelForStore(modelName, target, tenantContext.getStore());
      if (tenantModel) {
        return new (tenantModel as any)(...args);
      }
      return new (target as any)(...args);
    },
    apply(target, thisArg, args) {
      const tenantModel = getActiveModelForStore(modelName, target, tenantContext.getStore());
      if (tenantModel) {
        return Reflect.apply(tenantModel as any, thisArg, args);
      }
      return Reflect.apply(target as any, thisArg, args);
    }
  });
}
