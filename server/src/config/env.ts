import dotenv from 'dotenv';
import path from 'path';

// Check server/.env then root .env
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

export const ENV = {
  PORT: process.env.PORT ? parseInt(process.env.PORT) : 5000,
  NODE_ENV: process.env.NODE_ENV || 'development',
  MONGODB_URI: process.env.MONGODB_URI || '',
  MONGODB_URI_SECOND:
    process.env.MONGODB_URI_SECOND ||
    process.env.MONGODB_URI_SECONDARY ||
    process.env.MONGODB_URI_MADATHUKULAM ||
    '',
  SECONDARY_BRANCH_CODE: (process.env.SECONDARY_BRANCH_CODE || 'XX').trim().toUpperCase(),
  SECONDARY_BRANCH_ID: (process.env.SECONDARY_BRANCH_ID || '').trim(),
  JWT_SECRET: process.env.JWT_SECRET || 'vigo_mfi_jwt_secure_key_2026_super_secret',
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '24h',
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*'
};
