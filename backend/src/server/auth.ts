import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getDataStore, type DbUser } from './db.ts';

let devFallbackSigningSecret: string | null = null;

function cleanEnvValue(value: string | undefined): string {
  const trimmed = (value || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  if (!trimmed || trimmed.startsWith('MY_') || trimmed.startsWith('CHANGE_ME')) {
    return '';
  }
  return trimmed;
}

export function validateAuthSecrets(): void {
  if (process.env.NODE_ENV === 'production') {
    const missing: string[] = [];
    if (!cleanEnvValue(process.env.SESSION_SECRET)) {
      missing.push('SESSION_SECRET');
    }
    if (!cleanEnvValue(process.env.OTP_HMAC_SECRET)) {
      missing.push('OTP_HMAC_SECRET');
    }
    if (missing.length > 0) {
      throw new Error(
        `Missing required production authentication secret(s): ${missing.join(', ')}. Configure non-empty values in server environment variables before starting in production mode.`,
      );
    }
  }
}

function getSessionSigningSecret(): string {
  const configured = cleanEnvValue(process.env.SESSION_SECRET);
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    validateAuthSecrets();
  }
  if (!devFallbackSigningSecret) {
    devFallbackSigningSecret = crypto.randomBytes(32).toString('hex');
  }
  return devFallbackSigningSecret;
}

function getOtpHmacSecret(): string {
  const configured = cleanEnvValue(process.env.OTP_HMAC_SECRET);
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    validateAuthSecrets();
  }
  return getSessionSigningSecret();
}

export const SUPPORTED_BACKEND_LANGUAGES = new Set([
  'en',
  'hi',
  'or',
  'bn',
  'ta',
  'te',
  'mr',
  'gu',
  'kn',
  'ml',
]);

export function getAuthMode() {
  return {
    mode: 'local_dev' as const,
    label: 'KOHRA SAATHI Email OTP Session Auth',
    region: process.env.NODE_ENV === 'production' ? cleanEnvValue(process.env.AWS_REGION) || 'production' : 'local',
  };
}

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter.';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter.';
  }
  if (!/[0-9]/.test(password)) {
    return 'Password must include at least one number.';
  }
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function hashCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

export function hashOtp(code: string, userId: string, purpose: string): string {
  return crypto
    .createHmac('sha256', getOtpHmacSecret())
    .update(`${purpose}:${userId}:${code}`)
    .digest('hex');
}

export function verifyOtpHash(code: string, userId: string, purpose: string, storedHash: string): boolean {
  const candidate = Buffer.from(hashOtp(code, userId, purpose), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  if (candidate.length === 0 || candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

export function generateSixDigitCode(): string {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

export function signSessionToken(user: Pick<DbUser, 'id' | 'email' | 'token_version'>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      tv: Number(user.token_version ?? 1),
      iat: nowSec,
      exp: nowSec + 60 * 60 * 12, // 12 hours
    }),
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export function verifySessionToken(token: string): { sub: string; email: string; tv: number } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningSecret())
    .update(`${header}.${payload}`)
    .digest('base64url');
  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed?.sub || !parsed?.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      sub: String(parsed.sub),
      email: String(parsed.email || ''),
      tv: typeof parsed.tv === 'number' && Number.isFinite(parsed.tv) ? parsed.tv : 1,
    };
  } catch {
    return null;
  }
}

export interface AuthenticatedRequest extends Request {
  authUser?: DbUser;
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    const claims = verifySessionToken(token);
    if (!claims) {
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }
    const row = await getDataStore().users.findById(claims.sub);
    if (!row) {
      res.status(401).json({ error: 'User account no longer exists.' });
      return;
    }
    if (Number(row.token_version ?? 1) !== claims.tv) {
      res.status(401).json({ error: 'Session has been invalidated. Please sign in again.' });
      return;
    }
    if (!row.email_verified) {
      res.status(403).json({
        error: 'Email verification is required before accessing protected resources.',
        requiresVerification: true,
        email: row.email,
      });
      return;
    }
    req.authUser = row;
    next();
  } catch (err) {
    next(err);
  }
}
