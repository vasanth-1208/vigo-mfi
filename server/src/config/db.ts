import mongoose from 'mongoose';
import { ENV } from './env';
import { setSecondaryConnection, syncSecondaryBranchIds } from './tenantContext';
import '../models';

let mongod: { getUri(): string; stop(): Promise<void> } | null = null;
let secondaryConn: mongoose.Connection | null = null;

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
    console.log('Primary MongoDB (Punjai Puliyampatti - PP) connected successfully.');
    void ensurePermanentDeletedRecords(mongoose.connection);

    // Dynamically register secondary branch ObjectId(s) matching SECONDARY_BRANCH_CODE (e.g. XX)
    try {
      const { Branch } = await import('../models/Branch');
      const allBranches = await Branch.find({}).select('_id code').lean();
      syncSecondaryBranchIds(allBranches as any[]);
    } catch {
      // Non-fatal during initial boot before models/branches exist
    }

    // Connect to secondary branch cluster if configured
    const secUri = ENV.MONGODB_URI_SECOND;
    if (secUri) {
      if (secUri.endsWith('/')) {
        console.log('Warning: MONGODB_URI_SECOND ends with "/"; ensure a database name is specified after "/".');
      }
      console.log(`Connecting to Secondary Branch MongoDB at: ${secUri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@')}`);
      secondaryConn = await mongoose.createConnection(secUri).asPromise();
      setSecondaryConnection(secondaryConn);
      console.log(`Secondary Branch (${ENV.SECONDARY_BRANCH_CODE || 'XX'}) MongoDB connected successfully.`);
      void ensurePermanentDeletedRecords(secondaryConn);
    } else {
      console.log('Notice: MONGODB_URI_SECOND not set; running in single-database mode.');
    }
  } catch (error) {
    console.error('MongoDB connection error:', error);
    process.exit(1);
  }
}

export async function disconnectDB(): Promise<void> {
  try {
    await mongoose.disconnect();
    if (secondaryConn) {
      await secondaryConn.close();
      setSecondaryConnection(null);
    }
    if (mongod) {
      await mongod.stop();
    }
    console.log('MongoDB disconnected.');
  } catch (error) {
    console.error('Error disconnecting MongoDB:', error);
  }
}
