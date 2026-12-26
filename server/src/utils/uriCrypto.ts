import crypto from 'crypto';
import { ENV } from '../config/env';

const ENVELOPE_PREFIX = 'v1:';
const KEY_SALT = 'mfi-branch-mongo-uri-key-v1';

function deriveAesKey(): Buffer {
  const secret = ENV.JWT_SECRET || 'fallback-dev-jwt-secret-change-in-prod';
  return crypto.createHash('sha256').update(`${secret}:${KEY_SALT}`).digest();
}

export function validateMongoUriFormat(rawUri: string): { valid: boolean; error?: string; normalized?: string } {
  const uri = String(rawUri || '').trim();
  if (!uri) {
    return { valid: false, error: 'MongoDB URI is required.' };
  }
  if (!/^mongodb(\+srv)?:\/\/.+/i.test(uri)) {
    return { valid: false, error: 'MongoDB URI must start with mongodb:// or mongodb+srv://.' };
  }
  if (/\s/.test(uri)) {
    return { valid: false, error: 'MongoDB URI must not contain whitespace.' };
  }
  try {
    const normalizedForUrl = uri.replace(/^mongodb\+srv:\/\//i, 'https://').replace(/^mongodb:\/\//i, 'http://');
    const parsed = new URL(normalizedForUrl);
    if (!parsed.hostname) {
      return { valid: false, error: 'MongoDB URI is missing a cluster/host name.' };
    }
    const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0];
    if (!dbName) {
      return {
        valid: false,
        error: 'MongoDB URI must include a database name in the path (e.g. ...mongodb.net/branch_db_name).'
      };
    }
    return { valid: true, normalized: uri };
  } catch {
    return { valid: false, error: 'Invalid MongoDB URI format.' };
  }
}

export function encryptMongoUri(plainUri: string): string {
  const trimmed = String(plainUri || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith(ENVELOPE_PREFIX)) return trimmed;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveAesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptMongoUri(encryptedEnvelope?: string | null): string {
  const raw = String(encryptedEnvelope || '').trim();
  if (!raw) return '';
  if (!raw.startsWith(ENVELOPE_PREFIX)) {
    return raw;
  }
  const parts = raw.slice(ENVELOPE_PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Corrupted encrypted MongoDB URI envelope.');
  }
  const [ivHex, tagHex, dataHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(dataHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveAesKey(), iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}

export function maskMongoUri(rawUri?: string | null): string {
  const uri = String(rawUri || '').trim();
  if (!uri) return '';
  try {
    const normalizedForUrl = uri.replace(/^mongodb\+srv:\/\//i, 'https://').replace(/^mongodb:\/\//i, 'http://');
    const parsed = new URL(normalizedForUrl);
    const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0] || 'default';
    return `${parsed.hostname} / ${dbName}`;
  } catch {
    return 'Dedicated MongoDB Cluster';
  }
}

export function extractMongoTargetKey(rawUri?: string | null): string {
  const uri = String(rawUri || '').trim();
  if (!uri) return '';
  try {
    const normalizedForUrl = uri.replace(/^mongodb\+srv:\/\//i, 'https://').replace(/^mongodb:\/\//i, 'http://');
    const parsed = new URL(normalizedForUrl);
    const dbName = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
    return `${parsed.host.toLowerCase()}/${dbName.toLowerCase()}`;
  } catch {
    return '';
  }
}
