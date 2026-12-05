import { AsyncLocalStorage } from 'async_hooks';
import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { ENV } from './env';

export interface TenantStore {
  isSecondaryCluster: boolean;
  branchId: string;
}

export const tenantContext = new AsyncLocalStorage<TenantStore>();

let secondaryConnection: mongoose.Connection | null = null;
const knownSchemas = new Map<string, mongoose.Schema>();
const secondaryBranchIds = new Set<string>();

export function registerSecondaryBranchId(branchId: string): void {
  const idStr = String(branchId || '').trim();
  if (idStr) secondaryBranchIds.add(idStr);
}

export function syncSecondaryBranchIds(branches: Array<{ _id?: any; code?: string }>, secondaryCode?: string): void {
  const targetCode = String(secondaryCode || ENV.SECONDARY_BRANCH_CODE || 'XX').trim().toUpperCase();
  if (!targetCode || !Array.isArray(branches)) return;
  secondaryBranchIds.clear();
  for (const b of branches) {
    if (b?._id && String(b.code || '').trim().toUpperCase() === targetCode) {
      secondaryBranchIds.add(String(b._id));
    }
  }
}

export function registerTenantSchema(modelName: string, schema: mongoose.Schema) {
  knownSchemas.set(modelName, schema);
  if (secondaryConnection && !secondaryConnection.models[modelName]) {
    try {
      secondaryConnection.model(modelName, schema);
    } catch {}
  }
}

export function syncAllSchemasToConnection(conn: mongoose.Connection | null) {
  if (!conn) return;
  // 1. Sync from knownSchemas
  for (const [name, schema] of knownSchemas.entries()) {
    if (!conn.models[name]) {
      try {
        conn.model(name, schema);
      } catch {}
    }
  }
  // 2. Sync from default mongoose.models (captures Branch, User, Settings, etc.)
  for (const [name, model] of Object.entries(mongoose.models)) {
    if (!conn.models[name]) {
      try {
        conn.model(name, model.schema);
      } catch {}
    }
  }
}

export function setSecondaryConnection(conn: mongoose.Connection | null) {
  secondaryConnection = conn;
  if (conn) {
    syncAllSchemasToConnection(conn);
  }
}

export function getSecondaryConnection(): mongoose.Connection | null {
  return secondaryConnection;
}

export function isSecondaryBranch(branchIdOrCode: string): boolean {
  const branchParam = String(branchIdOrCode || '').trim();
  if (!branchParam) return false;
  const upper = branchParam.toUpperCase();
  if (upper === 'SECONDARY') return true;
  if (ENV.SECONDARY_BRANCH_ID && branchParam === ENV.SECONDARY_BRANCH_ID) return true;
  if (secondaryBranchIds.has(branchParam)) return true;
  if (upper === (ENV.SECONDARY_BRANCH_CODE || 'XX')) return true;
  return false;
}

export function updateTenantContext(branchIdOrCode: string): void {
  const store = tenantContext.getStore();
  if (store) {
    store.branchId = branchIdOrCode;
    store.isSecondaryCluster = isSecondaryBranch(branchIdOrCode);
  }
}

/**
 * Run an async callback within a specific tenant context.
 */
export async function withTenant<T>(branchIdOrCode: string, fn: () => Promise<T>): Promise<T> {
  const isSecondaryCluster = isSecondaryBranch(branchIdOrCode);
  if (isSecondaryCluster && secondaryConnection) {
    syncAllSchemasToConnection(secondaryConnection);
  }
  return tenantContext.run({ isSecondaryCluster, branchId: branchIdOrCode }, fn);
}

/**
 * Express middleware that extracts active branch context from headers, query params, body, or user session.
 * Automatically scopes all model operations within the request lifecycle to the appropriate MongoDB cluster.
 */
export function tenantMiddleware(req: Request, res: Response, next: NextFunction) {
  const branchHeader = (req.headers['x-branch-id'] || req.headers['x-branch-code'] || '') as string;
  const branchQuery = (req.query.branchId || '') as string;
  const branchBody = (req.body?.branchId || '') as string;
  const userBranch = (req as any).user?.branchId ? String((req as any).user.branchId) : '';

  const branchParam = String(branchHeader || branchQuery || branchBody || userBranch || '').trim();
  const isSecondaryCluster = isSecondaryBranch(branchParam);

  if (isSecondaryCluster && secondaryConnection) {
    syncAllSchemasToConnection(secondaryConnection);
  }

  tenantContext.run({ isSecondaryCluster, branchId: branchParam }, () => {
    next();
  });
}

/**
 * Creates a transparent tenant-aware Mongoose model.
 * In secondary branch cluster context, calls are routed to secondaryConnection when configured.
 * In primary / default context, calls are routed to primary mongoose.connection.
 */
export function createTenantModel<M extends mongoose.Model<any>>(
  modelName: string,
  defaultModel: M
): M {
  registerTenantSchema(modelName, defaultModel.schema);
  return new Proxy(defaultModel, {
    get(target, prop, receiver) {
      const store = tenantContext.getStore();
      if (store?.isSecondaryCluster && secondaryConnection) {
        let secModel = secondaryConnection.models[modelName];
        if (!secModel) {
          try {
            secModel = secondaryConnection.model(modelName, defaultModel.schema);
          } catch {
            secModel = secondaryConnection.models[modelName] || (target as any);
          }
        }
        const value = Reflect.get(secModel, prop, secModel);
        if (typeof value === 'function') {
          return value.bind(secModel);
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
      const store = tenantContext.getStore();
      if (store?.isSecondaryCluster && secondaryConnection) {
        let secModel = secondaryConnection.models[modelName];
        if (!secModel) {
          try {
            secModel = secondaryConnection.model(modelName, defaultModel.schema);
          } catch {
            secModel = secondaryConnection.models[modelName] || (target as any);
          }
        }
        return new (secModel as any)(...args);
      }
      return new (target as any)(...args);
    },
    apply(target, thisArg, args) {
      const store = tenantContext.getStore();
      if (store?.isSecondaryCluster && secondaryConnection) {
        let secModel = secondaryConnection.models[modelName];
        if (!secModel) {
          try {
            secModel = secondaryConnection.model(modelName, defaultModel.schema);
          } catch {
            secModel = secondaryConnection.models[modelName] || (target as any);
          }
        }
        return Reflect.apply(secModel as any, thisArg, args);
      }
      return Reflect.apply(target as any, thisArg, args);
    }
  });
}
