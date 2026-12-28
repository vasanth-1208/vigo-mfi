import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';

// Check server/.env then root .env
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

// Never sign tokens with a value that is visible in the source code.
function resolveJwtSecret(): string {
  const secret = (process.env.JWT_SECRET || '').trim();
  if (secret && secret !== 'your_jwt_secret_key_here') return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET must be set to a long random value in production');
  }
  return crypto.randomBytes(48).toString('hex');
}

export const ENV = {
  PORT: process.env.PORT ? parseInt(process.env.PORT) : 5000,
  NODE_ENV: process.env.NODE_ENV || 'development',
  MONGODB_URI: process.env.MONGODB_URI || '',
  JWT_SECRET: resolveJwtSecret(),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '24h',
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*'
};
