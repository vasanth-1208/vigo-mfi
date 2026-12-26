import mongoose from 'mongoose';
import { ENV } from './env';
import {
  clearDynamicBranchConnections,
  registerBranchConnection,
  unregisterBranchConnection
} from './tenantContext';
import { decryptMongoUri, maskMongoUri, validateMongoUriFormat } from '../utils/uriCrypto';
import '../models';

let mongod: { getUri(): string; stop(): Promise<void> } | null = null;

async function ensurePermanentDeletedRecords(conn: mongoose.Connection): Promise<void> {
  try {
    const col = conn.collection('deletedrecords');
    const indexes = await col.indexes().catch(() => []);
    for (const idx of indexes as any[]) {
      if (idx?.name && (idx.expireAfterSeconds !== undefined || idx.key?.expiresAt !== undefined)) {
        await col.dropIndex(idx.name).catch(() => {});
      }
    }
    await col.updateMany({ expiresAt: { $ne: null } }, { $set: { expiresAt: null } }).catch(() => {});
  } catch {
    // Non-fatal if collection does not exist yet
  }
}

export async function testMongoUriConnection(rawUri: string): Promise<{
  ok: boolean;
  maskedHost: string;
  latencyMs: number;
  message: string;
}> {
  const fmt = validateMongoUriFormat(rawUri);
  if (!fmt.valid || !fmt.normalized) {
    return { ok: false, maskedHost: '', latencyMs: 0, message: fmt.error || 'Invalid MongoDB URI.' };
  }
  const maskedHost = maskMongoUri(fmt.normalized);
  const start = Date.now();
  const timeoutMs = process.env.NODE_ENV === 'test' ? 2000 : 6000;
  let tempConn: mongoose.Connection | null = null;
  try {
    tempConn = await mongoose
      .createConnection(fmt.normalized, {
        maxPoolSize: 2,
        serverSelectionTimeoutMS: timeoutMs,
        connectTimeoutMS: timeoutMs
      })
      .asPromise();
    await tempConn.db?.admin().ping();
    return {
      ok: true,
      maskedHost,
      latencyMs: Date.now() - start,
      message: `Connected cleanly to ${maskedHost}`
    };
  } catch (err: any) {
    return {
      ok: false,
      maskedHost,
      latencyMs: Date.now() - start,
      message: err?.message || 'Failed to connect to MongoDB URI.'
    };
  } finally {
    if (tempConn) {
      await tempConn.close().catch(() => {});
    }
  }
}

export async function connectBranchDedicatedDb(branch: {
  _id: any;
  code?: string;
  dbMode?: string;
  mongoUriEncrypted?: string;
  plainMongoUri?: string;
}): Promise<mongoose.Connection | null> {
  const plainUri = branch.plainMongoUri
    ? String(branch.plainMongoUri).trim()
    : decryptMongoUri(branch.mongoUriEncrypted);
  if (!plainUri) return null;

  const branchId = String(branch._id);
  const conn = await mongoose
    .createConnection(plainUri, {
      maxPoolSize: 5,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000
    })
    .asPromise();

  const oldConn = unregisterBranchConnection(branchId);
  registerBranchConnection(branchId, conn, [branch.code || '']);
  if (oldConn && oldConn !== conn) {
    await oldConn.close().catch(() => {});
  }
  void ensurePermanentDeletedRecords(conn);
  return conn;
}

export async function closeBranchDedicatedDb(branchId: string): Promise<void> {
  const existing = unregisterBranchConnection(branchId);
  if (existing) {
    await existing.close().catch(() => {});
  }
}

export async function connectDB(): Promise<void> {
  try {
    let uri = ENV.MONGODB_URI;

    if (!uri) {
      console.log('No MONGODB_URI provided in environment. Initializing MongoMemoryServer for development/testing...');
      const memoryPkg = 'mongodb-memory-server';
      const { MongoMemoryServer } = require(memoryPkg);
      mongod = await MongoMemoryServer.create();
      uri = mongod!.getUri();
      console.log(`MongoMemoryServer running at: ${uri}`);
    } else {
      if (uri && uri.endsWith('/')) {
        uri = `${uri}vigo_mfi?retryWrites=true&w=majority`;
      }
      console.log(`Connecting to Primary MongoDB at: ${uri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@')}`);
    }

    await mongoose.connect(uri);
    console.log('Primary MongoDB connected successfully.');
    void ensurePermanentDeletedRecords(mongoose.connection);

    // Connect all active branches configured as DEDICATED in Primary Branch records
    try {
      const { Branch } = await import('../models/Branch');
      const dedicatedBranches = await Branch.find({ active: true, dbMode: 'DEDICATED' })
        .select('_id code dbMode +mongoUriEncrypted')
        .lean();
      for (const b of dedicatedBranches as any[]) {
        if (!b?.mongoUriEncrypted) continue;
        try {
          await connectBranchDedicatedDb(b);
          console.log(`Dedicated branch DB connected for ${b.code || b._id} (${maskMongoUri(decryptMongoUri(b.mongoUriEncrypted))}).`);
        } catch (branchErr: any) {
          console.error(`Warning: Failed to connect dedicated DB for branch ${b.code || b._id}:`, branchErr?.message || branchErr);
        }
      }
    } catch {
      // Non-fatal during initial boot before branches exist
    }
  } catch (error) {
    console.error('MongoDB connection error:', error);
    process.exit(1);
  }
}

export async function disconnectDB(): Promise<void> {
  try {
    for (const conn of clearDynamicBranchConnections()) {
      await conn.close().catch(() => {});
    }
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
    console.log('MongoDB disconnected.');
  } catch (error) {
    console.error('Error disconnecting MongoDB:', error);
  }
}
