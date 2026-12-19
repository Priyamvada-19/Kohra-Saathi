import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  SUPPORTED_BACKEND_LANGUAGES,
  generateSixDigitCode,
  getAuthMode,
  hashOtp,
  hashPassword,
  requireAuth,
  signSessionToken,
  validateAuthSecrets,
  validatePasswordStrength,
  verifyOtpHash,
  verifyPassword,
  type AuthenticatedRequest,
} from './backend/src/server/auth.ts';
import {
  DuplicateEmailError,
  getDataStore,
  getDataStoreMode,
  sanitizePublicUser,
  validateDatabaseConfig,
  type DbEmailOtp,
} from './backend/src/server/db.ts';
import { ResendEmailProvider, type EmailProviderAdapter } from './backend/src/server/integrations/emailProvider.ts';
import { generateJourneyAdvice } from './backend/src/server/integrations/geminiAdvisor.ts';
import { isWithinIndiaBounds, searchIndianLocations } from './backend/src/server/integrations/geocode.ts';
import { calculateIndiaRoute } from './backend/src/server/integrations/routing.ts';
import { fetchLocationCurrentWeather } from './backend/src/server/integrations/weather.ts';
import { evaluateDepartureComparisons, type SimulatedWindowResult } from './backend/src/server/integrations/departureComparison.ts';
import {
  assessRouteSegmentsWithEngine,
  runMonitorCheckForJourney,
  startLocalMonitoringScheduler,
} from './backend/src/server/monitoring.ts';
import { loadSsmSecretsIfConfigured } from './backend/src/server/secrets.ts';

const PORT = Number(process.env.PORT) || 3000;
const VALID_MODES = new Set(['car', 'bus', 'two_wheeler', 'other']);
const OTP_EXPIRY_MINUTES = 10;
const OTP_EXPIRY_MS = OTP_EXPIRY_MINUTES * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_HOURLY_EMAIL_CAP = 8;

// Simple sliding-window rate limiter per IP
function createRateLimiter(windowMs: number, maxRequests: number) {
  const hits = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
    if (arr.length >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
      return;
    }
    arr.push(now);
    hits.set(ip, arr);
    next();
  };
}

export function parseAllowedOrigins(env: NodeJS.ProcessEnv = process.env, port: number = Number(env.PORT) || 3000): Set<string> {
  const origins = new Set<string>();
  const isProd = env.NODE_ENV === 'production';

  if (!isProd) {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
    origins.add(`http://localhost:${port}`);
    origins.add(`http://127.0.0.1:${port}`);
  }

  const addIfValidOrigin = (raw?: string) => {
    const cleaned = (raw || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
    if (!cleaned || cleaned === '*' || cleaned === 'MY_APP_URL') return;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        origins.add(parsed.origin);
      }
    } catch {
      // ignore invalid origin entries
    }
  };

  addIfValidOrigin(env.APP_URL);
  addIfValidOrigin(env.APP_BASE_URL);

  for (const entry of (env.ALLOWED_ORIGINS || '').split(',')) {
    addIfValidOrigin(entry);
  }

  return origins;
}

export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: Set<string>,
  requestHost?: string,
  isProd: boolean = process.env.NODE_ENV === 'production',
): boolean {
  if (!origin) return true;
  if (origin === 'null') return false;
  if (allowedOrigins.has(origin)) return true;

  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (requestHost && parsed.host === requestHost) {
      return true;
    }
    if (!isProd && parsed.protocol === 'https:' && parsed.hostname.endsWith('.run.app')) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}

async function countRecentOtpsForEmail(
  email: string,
  purpose: 'email_verification' | 'password_reset',
  windowMs: number,
): Promise<number> {
  const sinceIso = new Date(Date.now() - windowMs).toISOString();
  return getDataStore().otps.countRecentOtps(email, purpose, sinceIso);
}

async function issueEmailOtp(params: {
  userId: string;
  email: string;
  purpose: 'email_verification' | 'password_reset';
  requestIp: string;
}): Promise<{ otp: DbEmailOtp; otpId: string; code: string; expiresAtIso: string }> {
  const nowIso = new Date().toISOString();
  const otpId = crypto.randomUUID();
  const code = generateSixDigitCode();
  const otpHash = hashOtp(code, params.userId, params.purpose);
  const expiresAtIso = new Date(Date.now() + OTP_EXPIRY_MS).toISOString();

  const otp = await getDataStore().otps.issueOtp({
    id: otpId,
    userId: params.userId,
    email: params.email,
    otpHash,
    purpose: params.purpose,
    expiresAtIso,
    maxAttempts: OTP_MAX_ATTEMPTS,
    requestIp: params.requestIp,
    createdAtIso: nowIso,
  });

  return { otp, otpId, code, expiresAtIso };
}

export async function createKohraApp(options?: {
  emailProvider?: EmailProviderAdapter;
  mountVite?: boolean;
}): Promise<Express> {
  validateAuthSecrets();
  validateDatabaseConfig();

  const app = express();
  const emailProvider: EmailProviderAdapter = options?.emailProvider ?? new ResendEmailProvider();

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  const allowedOrigins = parseAllowedOrigins();
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    res.setHeader('Vary', 'Origin');

    if (origin) {
      const requestHost = req.get('x-forwarded-host') || req.get('host');
      if (!isOriginAllowed(origin, allowedOrigins, requestHost)) {
        res.status(403).json({ error: 'Origin is not allowed by CORS policy.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const apiLimiter = createRateLimiter(60 * 1000, 120);
  const authLimiter = createRateLimiter(60 * 1000, 25);
  const otpRequestLimiter = createRateLimiter(15 * 60 * 1000, 20);
  app.use('/api', apiLimiter);

  // ---------------- HEALTH & CONFIG ----------------
  app.get('/api/health', (_req, res) => {
    const authMode = getAuthMode();
    const routingProvider = process.env.GOOGLE_ROUTES_API_KEY?.trim()
      ? 'Google Routes API'
      : process.env.ORS_API_KEY?.trim()
        ? 'OpenRouteService'
        : process.env.OSRM_BASE_URL?.trim() && !process.env.OSRM_BASE_URL.includes('project-osrm.org')
          ? 'OSRM Private Instance'
          : 'OSRM Demo Server (Dev)';

    const weatherUrl = process.env.WEATHER_API_BASE_URL?.trim();
    const weatherLabel =
      weatherUrl && !weatherUrl.includes('open-meteo.com')
        ? 'Custom Weather API'
        : 'Open-Meteo Weather & Forecast API';

    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      authMode,
      integrations: {
        weather: weatherLabel,
        geocoding: process.env.GEOCODING_API_URL?.trim()
          ? 'Open-Meteo Geocoding API (+ OSM PIN fallback)'
          : 'OpenStreetMap Nominatim (India)',
        routing: routingProvider,
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim() && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
        emailConfigured: emailProvider.isConfigured(),
        emailProvider: emailProvider.name,
        awsDynamoConfigured: getDataStoreMode() === 'dynamodb',
        awsSnsConfigured: false,
      },
    });
  });

  // ---------------- AUTHENTICATION & REAL EMAIL OTP ----------------
  app.post('/api/auth/register', authLimiter, otpRequestLimiter, async (req, res) => {
    try {
      const { fullName, email, password, confirmPassword, phone, privacyConsent, preferredLanguage } = req.body || {};
      if (!fullName || typeof fullName !== 'string' || fullName.trim().length < 2) {
        res.status(400).json({ error: 'Please enter your full name (at least 2 characters).' });
        return;
      }
      const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please provide a valid email address.' });
        return;
      }
      const pwErr = validatePasswordStrength(password);
      if (pwErr) {
        res.status(400).json({ error: pwErr });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Passwords do not match.' });
        return;
      }
      if (privacyConsent !== true) {
        res.status(400).json({ error: 'You must agree to the Privacy Policy to create an account.' });
        return;
      }

      const store = getDataStore();
      const existing = await store.users.findByEmail(cleanEmail);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const id = crypto.randomUUID();
      const passwordHash = await hashPassword(password);
      const nowIso = new Date().toISOString();
      const cleanLang = SUPPORTED_BACKEND_LANGUAGES.has(preferredLanguage) ? preferredLanguage : 'en';

      try {
        await store.users.createUser({
          id,
          fullName: fullName.trim(),
          email: cleanEmail,
          passwordHash,
          phone: typeof phone === 'string' && phone.trim() ? phone.trim() : null,
          preferredLanguage: cleanLang,
          nowIso,
        });
      } catch (createErr) {
        if (createErr instanceof DuplicateEmailError) {
          res.status(409).json({ error: 'An account with this email already exists.' });
          return;
        }
        throw createErr;
      }

      const requestIp = req.ip || req.socket.remoteAddress || 'unknown';
      const { otp, code, expiresAtIso } = await issueEmailOtp({
        userId: id,
        email: cleanEmail,
        purpose: 'email_verification',
        requestIp,
      });

      const authMode = getAuthMode();

      try {
        await emailProvider.sendVerificationOtp({
          to: cleanEmail,
          fullName: fullName.trim(),
          code,
          expiresMinutes: OTP_EXPIRY_MINUTES,
        });
      } catch (emailErr) {
        await store.otps.invalidateOtp(otp, new Date().toISOString());
        const status = emailProvider.isConfigured() ? 502 : 503;
        res.status(status).json({
          error: (emailErr as Error).message || 'Verification email could not be delivered.',
          code: 'EMAIL_DELIVERY_FAILED',
          email: cleanEmail,
          requiresVerification: true,
          pendingVerification: true,
          emailSent: false,
          authMode,
        });
        return;
      }

      res.status(201).json({
        message: 'Account created. We sent a 6-digit verification code to your email address.',
        email: cleanEmail,
        requiresVerification: true,
        emailSent: true,
        expiresAt: expiresAtIso,
        expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
        resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
        authMode,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Registration failed.' });
    }
  });

  app.post('/api/auth/verify-email', authLimiter, async (req, res) => {
    try {
      const { email, code } = req.body || {};
      const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
      const cleanCode = typeof code === 'string' ? code.trim().replace(/\s+/g, '') : '';
      if (!cleanEmail || !/^\d{6}$/.test(cleanCode)) {
        res.status(400).json({ error: 'Valid email address and 6-digit numeric verification code are required.' });
        return;
      }

      const store = getDataStore();
      const user = await store.users.findByEmail(cleanEmail);
      if (!user) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (user.email_verified) {
        res.status(400).json({ error: 'This email address is already verified. Please sign in.' });
        return;
      }

      const otpRow = await store.otps.getLatestOtp(user.id, cleanEmail, 'email_verification');

      if (!otpRow) {
        res.status(400).json({ error: 'No active verification code found. Please request a new code.' });
        return;
      }
      if (otpRow.used_at) {
        res.status(400).json({ error: 'This verification code has already been used. Please request a new code.' });
        return;
      }
      if (otpRow.invalidated_at) {
        res.status(400).json({ error: 'This verification code is no longer valid. Please request a new code.' });
        return;
      }
      if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
        res.status(400).json({
          error: 'Verification code has expired. Please request a new 6-digit code.',
          expired: true,
        });
        return;
      }
      if (otpRow.attempts >= otpRow.max_attempts) {
        res.status(429).json({
          error: 'Maximum verification attempts exceeded for this code. Please request a new code.',
          maxAttemptsReached: true,
          attemptsRemaining: 0,
        });
        return;
      }

      const matched = verifyOtpHash(cleanCode, user.id, 'email_verification', otpRow.otp_hash);
      if (!matched) {
        const attemptRes = await store.otps.incrementAttempts(otpRow);
        const remaining = attemptRes.remaining;
        const status = remaining === 0 ? 429 : 400;
        res.status(status).json({
          error:
            remaining > 0
              ? 'Invalid verification code. Please check your email and try again.'
              : 'Maximum verification attempts exceeded for this code. Please request a new code.',
          attemptsRemaining: remaining,
          maxAttemptsReached: remaining === 0,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const consumed = await store.otps.consumeOtp(otpRow, nowIso);
      if (!consumed) {
        res.status(400).json({ error: 'This verification code has already been used, expired, or invalidated. Please request a new code.' });
        return;
      }

      const updated = (await store.users.markEmailVerified(user.id, nowIso)) || user;
      const token = signSessionToken(updated);
      res.json({
        message: 'Email verified successfully.',
        token,
        user: sanitizePublicUser(updated),
        authMode: getAuthMode(),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Verification failed.' });
    }
  });

  const handleResendVerification = async (req: Request, res: Response) => {
    try {
      const cleanEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please provide a valid email address.' });
        return;
      }

      const store = getDataStore();
      const user = await store.users.findByEmail(cleanEmail);
      if (!user) {
        res.status(404).json({ error: 'No account found for that email address.' });
        return;
      }
      if (user.email_verified) {
        res.status(400).json({ error: 'This email address is already verified. Please sign in.' });
        return;
      }

      const latestOtp = await store.otps.getLatestOtp(user.id, cleanEmail, 'email_verification');

      if (latestOtp && !latestOtp.invalidated_at) {
        const elapsed = Date.now() - new Date(latestOtp.created_at).getTime();
        if (elapsed < OTP_RESEND_COOLDOWN_MS) {
          const retryAfterSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
          res.status(429).json({
            error: `Please wait ${retryAfterSeconds} second(s) before requesting a new verification code.`,
            retryAfterSeconds,
          });
          return;
        }
      }

      const hourlyCount = await countRecentOtpsForEmail(cleanEmail, 'email_verification', 60 * 60 * 1000);
      if (hourlyCount >= OTP_HOURLY_EMAIL_CAP) {
        res.status(429).json({
          error: 'Too many verification code requests for this email address. Please try again later.',
        });
        return;
      }

      const requestIp = req.ip || req.socket.remoteAddress || 'unknown';
      const { otp, code, expiresAtIso } = await issueEmailOtp({
        userId: user.id,
        email: cleanEmail,
        purpose: 'email_verification',
        requestIp,
      });

      const authMode = getAuthMode();

      try {
        await emailProvider.sendVerificationOtp({
          to: cleanEmail,
          fullName: user.full_name,
          code,
          expiresMinutes: OTP_EXPIRY_MINUTES,
        });
      } catch (emailErr) {
        await store.otps.invalidateOtp(otp, new Date().toISOString());
        const status = emailProvider.isConfigured() ? 502 : 503;
        res.status(status).json({
          error: (emailErr as Error).message || 'Verification email delivery failed.',
          code: 'EMAIL_DELIVERY_FAILED',
          emailSent: false,
          authMode,
        });
        return;
      }

      res.json({
        message: 'A new 6-digit verification code has been sent to your email address.',
        emailSent: true,
        expiresAt: expiresAtIso,
        expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
        resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
        authMode,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not resend verification code.' });
    }
  };

  app.post('/api/auth/resend-verification', authLimiter, otpRequestLimiter, handleResendVerification);
  app.post('/api/auth/resend-code', authLimiter, otpRequestLimiter, handleResendVerification);

  app.post('/api/auth/login', authLimiter, async (req, res) => {
    try {
      const { email, password } = req.body || {};
      const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
      if (!cleanEmail || typeof password !== 'string' || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }

      const user = await getDataStore().users.findByEmail(cleanEmail);
      if (!user) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const ok = await verifyPassword(password, user.password_hash);
      if (!ok) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      if (!user.email_verified) {
        res.status(403).json({
          error: 'Please verify your email address with the 6-digit code before signing in.',
          requiresVerification: true,
          email: user.email,
        });
        return;
      }

      const token = signSessionToken(user);
      res.json({
        token,
        user: sanitizePublicUser(user),
        authMode: getAuthMode(),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Sign in failed.' });
    }
  });

  const handlePasswordResetRequest = async (req: Request, res: Response) => {
    try {
      const cleanEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid registered email address.' });
        return;
      }

      const authMode = getAuthMode();
      if (!emailProvider.isConfigured()) {
        console.warn('[auth] Password reset requested while Resend email delivery is not configured.');
        res.status(503).json({
          error: 'Password reset email delivery is not configured on the server.',
          code: 'EMAIL_DELIVERY_FAILED',
          emailSent: false,
          authMode,
        });
        return;
      }

      const store = getDataStore();
      const user = await store.users.findByEmail(cleanEmail);
      if (!user) {
        // Persist cooldown & hourly limits for unknown emails in the active DataStore (stateless across Lambda/instances)
        const throttle = await store.otps.recordAndCheckUnknownReset(
          cleanEmail,
          Date.now(),
          OTP_RESEND_COOLDOWN_MS,
          OTP_HOURLY_EMAIL_CAP,
        );
        if (!throttle.allowed) {
          if (throttle.reason === 'cooldown') {
            res.status(429).json({
              error: `Please wait ${throttle.retryAfterSeconds} second(s) before requesting another reset code.`,
              retryAfterSeconds: throttle.retryAfterSeconds,
            });
            return;
          }
          res.status(429).json({
            error: 'Too many password reset requests for this email address. Please try again later.',
          });
          return;
        }

        res.json({
          message: 'If an account matches this email, a 6-digit reset code has been sent.',
          emailSent: true,
          expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
          resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
          authMode,
        });
        return;
      }

      const latestReset = await store.otps.getLatestOtp(user.id, cleanEmail, 'password_reset');

      if (latestReset && !latestReset.invalidated_at) {
        const elapsed = Date.now() - new Date(latestReset.created_at).getTime();
        if (elapsed < OTP_RESEND_COOLDOWN_MS) {
          const retryAfterSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
          res.status(429).json({
            error: `Please wait ${retryAfterSeconds} second(s) before requesting another reset code.`,
            retryAfterSeconds,
          });
          return;
        }
      }

      const hourlyCount = await countRecentOtpsForEmail(cleanEmail, 'password_reset', 60 * 60 * 1000);
      if (hourlyCount >= OTP_HOURLY_EMAIL_CAP) {
        res.status(429).json({
          error: 'Too many password reset requests for this email address. Please try again later.',
        });
        return;
      }

      const requestIp = req.ip || req.socket.remoteAddress || 'unknown';
      const { otp, code, expiresAtIso } = await issueEmailOtp({
        userId: user.id,
        email: cleanEmail,
        purpose: 'password_reset',
        requestIp,
      });

      try {
        await emailProvider.sendPasswordResetOtp({
          to: cleanEmail,
          fullName: user.full_name,
          code,
          expiresMinutes: OTP_EXPIRY_MINUTES,
        });
      } catch (emailErr) {
        await store.otps.invalidateOtp(otp, new Date().toISOString());
        console.warn('[auth] Password reset email delivery failed; OTP invalidated.');
        const status = emailProvider.isConfigured() ? 502 : 503;
        res.status(status).json({
          error: (emailErr as Error).message || 'Could not deliver password reset email. Please try again.',
          code: 'EMAIL_DELIVERY_FAILED',
          emailSent: false,
          authMode,
        });
        return;
      }

      res.json({
        message: 'If an account matches this email, a 6-digit reset code has been sent.',
        emailSent: true,
        expiresAt: expiresAtIso,
        expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
        resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
        authMode,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not process password reset request.' });
    }
  };

  app.post('/api/auth/forgot-password', authLimiter, otpRequestLimiter, handlePasswordResetRequest);
  app.post('/api/auth/resend-password-reset', authLimiter, otpRequestLimiter, handlePasswordResetRequest);

  app.post('/api/auth/verify-reset-code', authLimiter, async (req, res) => {
    try {
      const { email, code } = req.body || {};
      const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
      const cleanCode = typeof code === 'string' ? code.trim().replace(/\s+/g, '') : '';
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !/^\d{6}$/.test(cleanCode)) {
        res.status(400).json({ error: 'Valid email address and 6-digit reset code are required.' });
        return;
      }

      const store = getDataStore();
      const user = await store.users.findByEmail(cleanEmail);
      if (!user) {
        res.status(400).json({ error: 'Invalid or expired reset code.' });
        return;
      }

      const otpRow = await store.otps.getLatestOtp(user.id, cleanEmail, 'password_reset');

      if (!otpRow || otpRow.used_at || otpRow.invalidated_at) {
        res.status(400).json({ error: 'Invalid or expired reset code. Please request a new code.' });
        return;
      }
      if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
        res.status(400).json({
          error: 'This reset code has expired. Please request a new 6-digit code.',
          expired: true,
        });
        return;
      }
      if (otpRow.attempts >= otpRow.max_attempts) {
        res.status(429).json({
          error: 'Maximum verification attempts exceeded for this code. Please request a new reset code.',
          maxAttemptsReached: true,
          attemptsRemaining: 0,
        });
        return;
      }

      if (!verifyOtpHash(cleanCode, user.id, 'password_reset', otpRow.otp_hash)) {
        const attemptRes = await store.otps.incrementAttempts(otpRow);
        const remaining = attemptRes.remaining;
        const status = remaining === 0 ? 429 : 400;
        res.status(status).json({
          error:
            remaining > 0
              ? 'Invalid reset code. Please check your email and try again.'
              : 'Maximum verification attempts exceeded for this code. Please request a new reset code.',
          attemptsRemaining: remaining,
          maxAttemptsReached: remaining === 0,
        });
        return;
      }

      res.json({
        valid: true,
        message: 'Reset code verified. Please choose your new password.',
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Reset code verification failed.' });
    }
  });

  app.post('/api/auth/reset-password', authLimiter, async (req, res) => {
    try {
      const { email, code, newPassword, confirmPassword } = req.body || {};
      const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
      const cleanCode = typeof code === 'string' ? code.trim().replace(/\s+/g, '') : '';
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !/^\d{6}$/.test(cleanCode)) {
        res.status(400).json({ error: 'Valid email address and 6-digit reset code are required.' });
        return;
      }
      const pwErr = validatePasswordStrength(newPassword);
      if (pwErr) {
        res.status(400).json({ error: pwErr });
        return;
      }
      if (newPassword !== confirmPassword) {
        res.status(400).json({ error: 'Passwords do not match.' });
        return;
      }

      const store = getDataStore();
      const user = await store.users.findByEmail(cleanEmail);
      if (!user) {
        res.status(400).json({ error: 'Invalid or expired reset code.' });
        return;
      }

      const otpRow = await store.otps.getLatestOtp(user.id, cleanEmail, 'password_reset');

      if (!otpRow || otpRow.used_at || otpRow.invalidated_at) {
        res.status(400).json({ error: 'Invalid or expired reset code.' });
        return;
      }
      if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
        res.status(400).json({
          error: 'This reset code has expired. Please request a new 6-digit code.',
          expired: true,
        });
        return;
      }
      if (otpRow.attempts >= otpRow.max_attempts) {
        res.status(429).json({
          error: 'Maximum verification attempts exceeded for this code. Please request a new reset code.',
          maxAttemptsReached: true,
          attemptsRemaining: 0,
        });
        return;
      }

      if (!verifyOtpHash(cleanCode, user.id, 'password_reset', otpRow.otp_hash)) {
        const attemptRes = await store.otps.incrementAttempts(otpRow);
        const remaining = attemptRes.remaining;
        const status = remaining === 0 ? 429 : 400;
        res.status(status).json({
          error:
            remaining > 0
              ? 'Invalid reset code. Please check your email and try again.'
              : 'Maximum verification attempts exceeded for this code. Please request a new reset code.',
          attemptsRemaining: remaining,
          maxAttemptsReached: remaining === 0,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const consumed = await store.otps.consumeOtp(otpRow, nowIso);
      if (!consumed) {
        res.status(400).json({ error: 'Invalid or expired reset code.' });
        return;
      }

      const newHash = await hashPassword(newPassword);
      await store.otps.invalidateOtherUnusedOtps(user.id, cleanEmail, 'password_reset', otpRow.id, nowIso);
      await store.users.updatePasswordAndRevokeSessions(user.id, newHash, nowIso);

      res.json({ message: 'Your password has been successfully reset.' });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not reset password.' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: sanitizePublicUser(req.authUser!), authMode: getAuthMode() });
  });

  app.patch('/api/auth/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const u = req.authUser!;
      const {
        fullName,
        phone,
        defaultTravelMode,
        riskAlertThreshold,
        alertEmailEnabled,
        alertInappEnabled,
        preferredLanguage,
      } = req.body || {};

      const nextName = typeof fullName === 'string' && fullName.trim().length >= 2 ? fullName.trim() : u.full_name;
      const nextPhone = phone === null ? null : typeof phone === 'string' ? phone.trim() || null : u.phone;
      const nextMode = VALID_MODES.has(defaultTravelMode) ? defaultTravelMode : u.default_travel_mode;
      const nextThreshold =
        typeof riskAlertThreshold === 'number' && riskAlertThreshold >= 10 && riskAlertThreshold <= 95
          ? Math.round(riskAlertThreshold)
          : u.risk_alert_threshold;
      const nextEmailAlert = typeof alertEmailEnabled === 'boolean' ? alertEmailEnabled : Boolean(u.alert_email_enabled);
      const nextInappAlert = typeof alertInappEnabled === 'boolean' ? alertInappEnabled : Boolean(u.alert_inapp_enabled);
      const nextLang = SUPPORTED_BACKEND_LANGUAGES.has(preferredLanguage)
        ? preferredLanguage
        : u.preferred_language || 'en';

      const updated = await getDataStore().users.updateProfile(u.id, {
        fullName: nextName,
        phone: nextPhone,
        defaultTravelMode: nextMode,
        riskAlertThreshold: nextThreshold,
        alertEmailEnabled: nextEmailAlert,
        alertInappEnabled: nextInappAlert,
        preferredLanguage: nextLang,
        updatedAtIso: new Date().toISOString(),
      });

      res.json({ user: sanitizePublicUser(updated || u) });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not update profile.' });
    }
  });

  // ---------------- GEOCODING & WEATHER ----------------
  app.get('/api/geocode', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      if (q.trim().length < 2) {
        res.json({ results: [] });
        return;
      }
      const results = await searchIndianLocations(q);
      res.json({ results, provider: results[0]?.source || 'Open-Meteo Geocoding API' });
    } catch (err) {
      res.status(502).json({ error: `Location search failed: ${(err as Error).message}` });
    }
  });

  app.get('/api/weather', async (req, res) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !isWithinIndiaBounds(lat, lon)) {
      res.status(400).json({ error: 'Valid latitude and longitude within India are required.' });
      return;
    }
    const weather = await fetchLocationCurrentWeather(lat, lon);
    if (weather.availabilityStatus === 'unavailable') {
      res.status(502).json(weather);
      return;
    }
    res.json(weather);
  });

  // ---------------- ROUTE PREVIEW & WHAT-IF SIMULATOR ----------------
  app.post('/api/journeys/preview', async (req, res) => {
    try {
      const { originLat, originLon, originLabel, destLat, destLon, destinationLabel, travelMode, departureIso } =
        req.body || {};

      const oLat = Number(originLat);
      const oLon = Number(originLon);
      const dLat = Number(destLat);
      const dLon = Number(destLon);
      const mode = VALID_MODES.has(travelMode) ? travelMode : 'car';
      const depDate = new Date(departureIso || Date.now());
      if (!Number.isFinite(oLat) || !Number.isFinite(oLon) || !Number.isFinite(dLat) || !Number.isFinite(dLon)) {
        res.status(400).json({ error: 'Please select valid starting and destination locations.' });
        return;
      }
      if (Number.isNaN(depDate.getTime())) {
        res.status(400).json({ error: 'Invalid departure date or time.' });
        return;
      }

      const route = await calculateIndiaRoute({
        originLat: oLat,
        originLon: oLon,
        originLabel: String(originLabel || `${oLat.toFixed(2)}, ${oLon.toFixed(2)}`),
        destLat: dLat,
        destLon: dLon,
        destinationLabel: String(destinationLabel || `${dLat.toFixed(2)}, ${dLon.toFixed(2)}`),
        travelMode: mode,
        departureIso: depDate.toISOString(),
      });

      const { assessment } = await assessRouteSegmentsWithEngine({
        segments: route.segments,
        travelMode: mode,
      });

      res.json({
        route,
        assessment,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message || 'Could not evaluate route.' });
    }
  });

  app.post('/api/journeys/simulate', async (req, res) => {
    try {
      const {
        originLat,
        originLon,
        originLabel,
        destLat,
        destLon,
        destinationLabel,
        travelMode,
        departureWindows,
      } = req.body || {};

      const oLat = Number(originLat);
      const oLon = Number(originLon);
      const dLat = Number(destLat);
      const dLon = Number(destLon);
      if (!Number.isFinite(oLat) || !Number.isFinite(oLon) || !Number.isFinite(dLat) || !Number.isFinite(dLon)) {
        res.status(400).json({ error: 'Please select valid starting and destination coordinates.' });
        return;
      }

      const mode = VALID_MODES.has(travelMode) ? travelMode : 'car';
      const rawWindows: Array<{ id?: string; isOriginal?: boolean; label: string; departureIso: string }> =
        Array.isArray(departureWindows) ? departureWindows.slice(0, 5) : [];
      if (rawWindows.length === 0) {
        res.status(400).json({ error: 'At least one departure window is required.' });
        return;
      }

      const windows: Array<{ id: string; isOriginal: boolean; label: string; depMs: number }> = [];
      for (let i = 0; i < rawWindows.length; i++) {
        const win = rawWindows[i];
        const depMs = new Date(win?.departureIso).getTime();
        if (!win?.departureIso || !Number.isFinite(depMs)) {
          res.status(400).json({
            error: `Invalid departure timestamp for "${String(win?.label || `Window ${i + 1}`)}".`,
          });
          return;
        }
        windows.push({
          id: typeof win.id === 'string' && win.id.trim() ? win.id.trim() : i === 0 ? 'original' : `alt_${i}`,
          isOriginal: typeof win.isOriginal === 'boolean' ? win.isOriginal : i === 0,
          label: String(win.label || (i === 0 ? 'Original Departure' : `Alternative ${i}`)),
          depMs,
        });
      }

      const baseRoute = await calculateIndiaRoute({
        originLat: oLat,
        originLon: oLon,
        originLabel: String(originLabel || 'Origin'),
        destLat: dLat,
        destLon: dLon,
        destinationLabel: String(destinationLabel || 'Destination'),
        travelMode: mode,
        departureIso: new Date(windows[0].depMs).toISOString(),
      });

      const rawSimulatedWindows: SimulatedWindowResult[] = [];
      for (const win of windows) {
        const depMs = win.depMs;
        const shiftedSegments = baseRoute.segments.map((seg, idx) => {
          const frac = baseRoute.segments.length <= 1 ? 0 : idx / (baseRoute.segments.length - 1);
          return {
            ...seg,
            estimatedArrivalIso: new Date(depMs + frac * baseRoute.durationMin * 60 * 1000).toISOString(),
          };
        });
        const { assessment } = await assessRouteSegmentsWithEngine({
          segments: shiftedSegments,
          travelMode: mode,
        });

        // Estimate fog-adjusted duration transparently when visibility drops below 500m on segments
        const assessedSegs: any[] = assessment.segments || [];
        const foggySegments = assessedSegs.filter(
          (s: any) => typeof s.factors?.visibility?.inputs_used?.visibility_m === 'number' && s.factors.visibility.inputs_used.visibility_m < 500,
        ).length;
        const fogDelayMin = foggySegments * 12;
        const estimatedDurationMin = Math.round((baseRoute.durationMin + fogDelayMin) * 10) / 10;
        const estimatedArrivalIso = new Date(depMs + estimatedDurationMin * 60 * 1000).toISOString();

        const visValues = assessedSegs
          .map((s: any) => s.factors?.visibility?.inputs_used?.visibility_m)
          .filter((v: any) => typeof v === 'number' && Number.isFinite(v)) as number[];
        const lowestVisibilityM = visValues.length > 0 ? Math.min(...visValues) : null;

        const incompleteCount = Number(assessment.incomplete_segment_count || 0);
        const totalCount = Number(assessment.total_segment_count || assessedSegs.length || 0);
        const dataAvailabilityStatus: 'Complete' | 'Partial' | 'Unavailable' =
          totalCount === 0 || incompleteCount >= totalCount
            ? 'Unavailable'
            : incompleteCount > 0 || assessment.assessment_status === 'partial'
              ? 'Partial'
              : 'Complete';

        const hs = assessment.highest_risk_segment_summary;
        const highestRiskSegment = hs
          ? {
              segmentIndex: hs.segment_index,
              label: hs.label,
              distanceFromStartKm: hs.distance_from_start_km,
              estimatedArrivalIso: hs.estimated_arrival_iso,
              riskScore: hs.risk_score,
              riskCategory: hs.risk_category,
              confidenceScore: hs.confidence_score,
              forecastVisibilityM: hs.forecast_visibility_m,
              weatherDescription: hs.weather_description,
            }
          : null;

        rawSimulatedWindows.push({
          windowId: win.id,
          windowLabel: win.label,
          isOriginal: win.isOriginal,
          departureIso: new Date(depMs).toISOString(),
          estimatedArrivalIso,
          estimatedDurationMin,
          fogDelayNote:
            dataAvailabilityStatus === 'Unavailable'
              ? 'Hourly forecast coverage unavailable for this departure window.'
              : fogDelayMin > 0
                ? `Includes ~${fogDelayMin} min visibility caution buffer across ${foggySegments} foggy segment(s).`
                : 'Baseline routing duration (no severe fog slowdowns indicated in forecast).',
          assessmentStatus: assessment.assessment_status,
          dataAvailabilityStatus,
          riskScore: assessment.risk_score,
          riskCategory: assessment.risk_category,
          confidenceScore: assessment.confidence_score,
          confidenceReasons: assessment.confidence_reasons || [],
          dataStatus: assessment.data_status,
          summaryFactors: assessment.summary_factors,
          highestRiskSegment,
          lowestVisibilityM,
          incompleteSegmentCount: incompleteCount,
          totalSegmentCount: totalCount,
          segments: assessedSegs.map((s: any) => ({
            segmentIndex: s.segment_index,
            label: s.label,
            latitude: s.latitude,
            longitude: s.longitude,
            distanceFromStartKm: s.distance_from_start_km,
            estimatedArrivalIso: s.estimated_arrival_iso,
            riskScore: s.risk_score,
            riskCategory: s.risk_category,
            confidenceScore: s.confidence?.overall_confidence ?? 0,
            forecastVisibilityM: s.factors?.visibility?.inputs_used?.visibility_m ?? null,
            weatherDescription: s.weather_description || 'Unavailable',
            dataAvailability: s.data_type === 'unavailable' ? 'Unavailable' : s.assessment_status === 'incomplete' ? 'Partial' : 'Complete',
            assessmentStatus: s.assessment_status,
          })),
        });
      }

      const comparisonBundle = evaluateDepartureComparisons(rawSimulatedWindows);

      res.json({
        routeDistanceKm: baseRoute.distanceKm,
        baseDurationMin: baseRoute.durationMin,
        provider: baseRoute.provider,
        isFallback: baseRoute.isFallback,
        providerNotice: baseRoute.providerNotice,
        comparisons: comparisonBundle.comparisons,
        segmentComparisons: comparisonBundle.segmentComparisons,
        recommendation: comparisonBundle.recommendation,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message || 'Simulation failed.' });
    }
  });

  // ---------------- SAVED JOURNEYS (AUTH + USER ISOLATION) ----------------
  app.post('/api/journeys', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.authUser!;
      const { originLat, originLon, originLabel, destLat, destLon, destinationLabel, travelMode, departureIso, title } =
        req.body || {};

      const oLat = Number(originLat);
      const oLon = Number(originLon);
      const dLat = Number(destLat);
      const dLon = Number(destLon);
      const mode = VALID_MODES.has(travelMode) ? travelMode : 'car';
      const depDate = new Date(departureIso || Date.now());
      if (!Number.isFinite(oLat) || !Number.isFinite(oLon) || !Number.isFinite(dLat) || !Number.isFinite(dLon)) {
        res.status(400).json({ error: 'Please select valid starting and destination coordinates.' });
        return;
      }
      if (Number.isNaN(depDate.getTime())) {
        res.status(400).json({ error: 'Invalid departure date/time.' });
        return;
      }

      const route = await calculateIndiaRoute({
        originLat: oLat,
        originLon: oLon,
        originLabel: String(originLabel || 'Origin'),
        destLat: dLat,
        destLon: dLon,
        destinationLabel: String(destinationLabel || 'Destination'),
        travelMode: mode,
        departureIso: depDate.toISOString(),
      });

      const { assessment } = await assessRouteSegmentsWithEngine({
        segments: route.segments,
        travelMode: mode,
      });

      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const cleanTitle =
        typeof title === 'string' && title.trim()
          ? title.trim()
          : `${String(originLabel).split(',')[0]} to ${String(destinationLabel).split(',')[0]}`;

      const store = getDataStore();
      await store.journeys.create({
        id,
        userId: user.id,
        title: cleanTitle,
        originLabel: String(originLabel),
        originLat: oLat,
        originLon: oLon,
        destinationLabel: String(destinationLabel),
        destinationLat: dLat,
        destinationLon: dLon,
        travelMode: mode,
        departureIso: depDate.toISOString(),
        distanceKm: route.distanceKm,
        durationMin: route.durationMin,
        routeGeometryJson: JSON.stringify(route.geometry),
        routeProvider: route.provider,
        lastRiskScore: assessment.risk_score,
        lastRiskCategory: assessment.risk_category,
        lastConfidenceScore: assessment.confidence_score,
        lastAssessmentJson: JSON.stringify(assessment),
        lastCheckedAtIso: nowIso,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      });

      await store.assessments.create({
        id: crypto.randomUUID(),
        journeyId: id,
        userId: user.id,
        departureIso: depDate.toISOString(),
        riskScore: assessment.risk_score,
        riskCategory: assessment.risk_category,
        confidenceScore: assessment.confidence_score,
        assessmentStatus: assessment.assessment_status,
        dataStatus: assessment.data_status,
        assessmentJson: JSON.stringify(assessment),
        createdAtIso: nowIso,
      });

      res.status(201).json({
        journey: {
          id,
          title: cleanTitle,
          originLabel,
          originLat: oLat,
          originLon: oLon,
          destinationLabel,
          destinationLat: dLat,
          destinationLon: dLon,
          travelMode: mode,
          departureIso: depDate.toISOString(),
          distanceKm: route.distanceKm,
          durationMin: route.durationMin,
          geometry: route.geometry,
          routeProvider: route.provider,
          isFallback: route.isFallback,
          providerNotice: route.providerNotice,
          monitoringEnabled: false,
          lastRiskScore: assessment.risk_score,
          lastRiskCategory: assessment.risk_category,
          lastConfidenceScore: assessment.confidence_score,
          lastCheckedAt: nowIso,
          createdAt: nowIso,
        },
        assessment,
      });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message || 'Could not save journey.' });
    }
  });

  app.get('/api/journeys', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const rows = await getDataStore().journeys.listByUser(req.authUser!.id);

      const journeys = rows.map((r) => ({
        id: r.id,
        title: r.title,
        originLabel: r.origin_label,
        originLat: r.origin_lat,
        originLon: r.origin_lon,
        destinationLabel: r.destination_label,
        destinationLat: r.destination_lat,
        destinationLon: r.destination_lon,
        travelMode: r.travel_mode,
        departureIso: r.departure_iso,
        distanceKm: r.distance_km,
        durationMin: r.duration_min,
        geometry: JSON.parse(r.route_geometry_json || '[]'),
        routeProvider: r.route_provider,
        isFallback: String(r.route_provider || '').toLowerCase().includes('fallback'),
        monitoringEnabled: Boolean(r.monitoring_enabled),
        monitorIntervalMin: r.monitor_interval_min,
        lastRiskScore: r.last_risk_score,
        lastRiskCategory: r.last_risk_category,
        lastConfidenceScore: r.last_confidence_score,
        assessment: r.last_assessment_json ? JSON.parse(r.last_assessment_json) : null,
        lastCheckedAt: r.last_checked_at,
        createdAt: r.created_at,
      }));

      res.json({ journeys });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not load journeys.' });
    }
  });

  app.get('/api/journeys/:journeyId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const store = getDataStore();
      const r = await store.journeys.getByIdForUser(req.authUser!.id, req.params.journeyId);
      if (!r) {
        res.status(404).json({ error: 'Journey not found.' });
        return;
      }
      const history = await store.assessments.listByJourneyForUser(req.authUser!.id, r.id, 20);

      res.json({
        journey: {
          id: r.id,
          title: r.title,
          originLabel: r.origin_label,
          originLat: r.origin_lat,
          originLon: r.origin_lon,
          destinationLabel: r.destination_label,
          destinationLat: r.destination_lat,
          destinationLon: r.destination_lon,
          travelMode: r.travel_mode,
          departureIso: r.departure_iso,
          distanceKm: r.distance_km,
          durationMin: r.duration_min,
          geometry: JSON.parse(r.route_geometry_json || '[]'),
          routeProvider: r.route_provider,
          isFallback: String(r.route_provider || '').toLowerCase().includes('fallback'),
          monitoringEnabled: Boolean(r.monitoring_enabled),
          monitorIntervalMin: r.monitor_interval_min,
          lastRiskScore: r.last_risk_score,
          lastRiskCategory: r.last_risk_category,
          lastConfidenceScore: r.last_confidence_score,
          assessment: r.last_assessment_json ? JSON.parse(r.last_assessment_json) : null,
          lastCheckedAt: r.last_checked_at,
          createdAt: r.created_at,
        },
        history,
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not load journey details.' });
    }
  });

  app.delete('/api/journeys/:journeyId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const deleted = await getDataStore().journeys.deleteForUser(req.authUser!.id, req.params.journeyId);
      if (!deleted) {
        res.status(404).json({ error: 'Journey not found.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not delete journey.' });
    }
  });

  app.post('/api/journeys/:journeyId/assess', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const store = getDataStore();
      const r = await store.journeys.getByIdForUser(req.authUser!.id, req.params.journeyId);
      if (!r) {
        res.status(404).json({ error: 'Journey not found.' });
        return;
      }

      const route = await calculateIndiaRoute({
        originLat: r.origin_lat,
        originLon: r.origin_lon,
        originLabel: r.origin_label,
        destLat: r.destination_lat,
        destLon: r.destination_lon,
        destinationLabel: r.destination_label,
        travelMode: r.travel_mode as any,
        departureIso: r.departure_iso,
      });

      const { assessment } = await assessRouteSegmentsWithEngine({
        segments: route.segments,
        travelMode: r.travel_mode as any,
      });

      const nowIso = new Date().toISOString();
      await store.journeys.updateAssessmentForUser(req.authUser!.id, r.id, {
        distanceKm: route.distanceKm,
        durationMin: route.durationMin,
        routeGeometryJson: JSON.stringify(route.geometry),
        lastRiskScore: assessment.risk_score,
        lastRiskCategory: assessment.risk_category,
        lastConfidenceScore: assessment.confidence_score,
        lastAssessmentJson: JSON.stringify(assessment),
        lastCheckedAtIso: nowIso,
        updatedAtIso: nowIso,
      });

      await store.assessments.create({
        id: crypto.randomUUID(),
        journeyId: r.id,
        userId: req.authUser!.id,
        departureIso: r.departure_iso,
        riskScore: assessment.risk_score,
        riskCategory: assessment.risk_category,
        confidenceScore: assessment.confidence_score,
        assessmentStatus: assessment.assessment_status,
        dataStatus: assessment.data_status,
        assessmentJson: JSON.stringify(assessment),
        createdAtIso: nowIso,
      });

      res.json({ route, assessment });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message || 'Re-assessment failed.' });
    }
  });

  app.get('/api/journeys/:journeyId/timeline', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const r = await getDataStore().journeys.getByIdForUser(req.authUser!.id, req.params.journeyId);
      if (!r) {
        res.status(404).json({ error: 'Journey not found.' });
        return;
      }
      const assessment = r.last_assessment_json ? JSON.parse(r.last_assessment_json) : null;
      res.json({ segments: assessment?.segments || [], assessment });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not load timeline.' });
    }
  });

  app.post('/api/journeys/:journeyId/monitor', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const store = getDataStore();
      const enabled = Boolean(req.body?.enabled);
      const intervalMin =
        typeof req.body?.intervalMin === 'number' ? Math.max(15, Math.min(360, req.body.intervalMin)) : 60;

      const updated = await store.journeys.updateMonitoringForUser(
        req.authUser!.id,
        req.params.journeyId,
        enabled,
        intervalMin,
        new Date().toISOString(),
      );
      if (!updated) {
        res.status(404).json({ error: 'Journey not found.' });
        return;
      }

      let checkResult = null;
      if (enabled) {
        checkResult = await runMonitorCheckForJourney(updated);
      }

      res.json({ monitoringEnabled: enabled, monitorIntervalMin: intervalMin, checkResult });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not update monitoring.' });
    }
  });

  app.post('/api/journeys/:journeyId/monitor/check', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const r = await getDataStore().journeys.getByIdForUser(req.authUser!.id, req.params.journeyId);
      if (!r) {
        res.status(404).json({ error: 'Journey not found.' });
        return;
      }
      const result = await runMonitorCheckForJourney(r);
      res.json(result || { alertsCreated: 0 });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Monitor check failed.' });
    }
  });

  app.get('/api/journeys/:journeyId/alerts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const alerts = await getDataStore().alerts.listByJourneyForUser(req.authUser!.id, req.params.journeyId);
      res.json({ alerts });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not load journey alerts.' });
    }
  });

  // ---------------- ALERTS ----------------
  app.get('/api/alerts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const alerts = await getDataStore().alerts.listByUser(req.authUser!.id, 50);
      res.json({ alerts });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not load alerts.' });
    }
  });

  app.post('/api/alerts/:alertId/read', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      await getDataStore().alerts.markReadForUser(req.authUser!.id, req.params.alertId);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not mark alert as read.' });
    }
  });

  // ---------------- USER-REPORTED ROAD HAZARDS ----------------
  app.get('/api/hazards', async (_req, res) => {
    try {
      const nowIso = new Date().toISOString();
      const rows = await getDataStore().hazards.listActive(nowIso, 100);
      res.json({ hazards: rows });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not load hazards.' });
    }
  });

  app.post('/api/hazards', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { category, severity, description, latitude, longitude, locationLabel } = req.body || {};
      const validCategories = new Set(['Dense Fog', 'Waterlogging', 'Roadwork', 'Traffic Bottleneck', 'Black Ice / Frost']);
      const validSeverities = new Set(['low', 'moderate', 'high', 'critical']);
      const lat = Number(latitude);
      const lon = Number(longitude);

      if (!validCategories.has(category)) {
        res.status(400).json({ error: 'Invalid hazard category.' });
        return;
      }
      if (!validSeverities.has(severity)) {
        res.status(400).json({ error: 'Invalid hazard severity.' });
        return;
      }
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !isWithinIndiaBounds(lat, lon)) {
        res.status(400).json({ error: 'Hazard coordinates must fall within India.' });
        return;
      }
      if (typeof description !== 'string' || description.trim().length < 4) {
        res.status(400).json({ error: 'Please provide a brief description of the observed hazard.' });
        return;
      }

      const id = crypto.randomUUID();
      const now = Date.now();
      const reportedAt = new Date(now).toISOString();
      const expiresAt = new Date(now + 12 * 60 * 60 * 1000).toISOString();
      const cleanLabel =
        typeof locationLabel === 'string' && locationLabel.trim()
          ? locationLabel.trim()
          : `${lat.toFixed(3)}°N, ${lon.toFixed(3)}°E`;

      const hazard = await getDataStore().hazards.create({
        id,
        userId: req.authUser!.id,
        category,
        severity,
        description: description.trim(),
        latitude: lat,
        longitude: lon,
        locationLabel: cleanLabel,
        reportedAtIso: reportedAt,
        expiresAtIso: expiresAt,
      });

      res.status(201).json({ hazard });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not report hazard.' });
    }
  });

  app.delete('/api/hazards/:hazardId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const deleted = await getDataStore().hazards.deleteForUser(req.authUser!.id, req.params.hazardId);
      if (!deleted) {
        res.status(404).json({ error: 'Hazard report not found or not owned by your account.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message || 'Could not delete hazard report.' });
    }
  });

  // ---------------- GEMINI AI TRAVEL ADVISOR ----------------
  app.post('/api/advisor/explain', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { journeyTitle, travelMode, departureIso, distanceKm, durationMin, assessment, simulation, question, locale } =
        req.body || {};
      if (!assessment || !Array.isArray(assessment.segments)) {
        res.status(400).json({ error: 'Structured journey assessment data is required.' });
        return;
      }

      const requestedLocale = SUPPORTED_BACKEND_LANGUAGES.has(locale)
        ? locale
        : req.authUser?.preferred_language || 'en';

      const result = await generateJourneyAdvice({
        journeyTitle: String(journeyTitle || 'Planned Journey'),
        travelMode: String(travelMode || 'car'),
        departureIso: String(departureIso || new Date().toISOString()),
        distanceKm: Number(distanceKm || 0),
        durationMin: Number(durationMin || 0),
        assessment,
        simulation: simulation || undefined,
        userQuestion: typeof question === 'string' ? question : undefined,
        locale: requestedLocale,
      });

      res.json(result);
    } catch (err) {
      const msg = (err as Error).message || 'Gemini AI advisor unavailable.';
      const status = msg.includes('GEMINI_API_KEY') ? 503 : 502;
      res.status(status).json({ error: msg });
    }
  });

  // ---------------- VITE / STATIC SERVING ----------------
  if (options?.mountVite !== false) {
    if (process.env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) {
          next();
          return;
        }
        const indexFile = path.join(distDir, 'index.html');
        if (fs.existsSync(indexFile)) {
          res.sendFile(indexFile);
        } else {
          res.status(404).send('Build output not found.');
        }
      });
    }
  }

  return app;
}

async function startServer() {
  await loadSsmSecretsIfConfigured();
  validateAuthSecrets();
  validateDatabaseConfig();
  const app = await createKohraApp({ mountVite: true });
  const runningInLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (!runningInLambda && process.env.DISABLE_LOCAL_MONITOR_SCHEDULER !== 'true') {
    startLocalMonitoringScheduler();
  }
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KOHRA SAATHI server listening on http://0.0.0.0:${PORT}`);
  });
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
