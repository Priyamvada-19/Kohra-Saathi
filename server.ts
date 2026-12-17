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
  validatePasswordStrength,
  verifyOtpHash,
  verifyPassword,
  type AuthenticatedRequest,
} from './backend/src/server/auth.ts';
import { db, sanitizePublicUser, type DbEmailOtp, type DbUser } from './backend/src/server/db.ts';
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

const PORT = 3000;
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

function getAllowedOrigins(): Set<string> {
  const origins = new Set<string>(['http://localhost:3000', 'http://127.0.0.1:3000']);
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl && appUrl !== 'MY_APP_URL') {
    try {
      origins.add(new URL(appUrl).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }
  return origins;
}

function countRecentOtpsForEmail(email: string, purpose: string, windowMs: number): number {
  const sinceIso = new Date(Date.now() - windowMs).toISOString();
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM email_otps WHERE email = ? AND purpose = ? AND created_at >= ?')
    .get(email, purpose, sinceIso) as { cnt: number } | undefined;
  return Number(row?.cnt || 0);
}

function issueEmailOtp(params: {
  userId: string;
  email: string;
  purpose: 'email_verification' | 'password_reset';
  requestIp: string;
}): { otpId: string; code: string; expiresAtIso: string } {
  const nowIso = new Date().toISOString();
  // Invalidate any previously issued unused OTPs for this user + purpose
  db.prepare(
    `UPDATE email_otps
     SET invalidated_at = ?
     WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL`,
  ).run(nowIso, params.userId, params.purpose);

  const otpId = crypto.randomUUID();
  const code = generateSixDigitCode();
  const otpHash = hashOtp(code, params.userId, params.purpose);
  const expiresAtIso = new Date(Date.now() + OTP_EXPIRY_MS).toISOString();

  db.prepare(
    `INSERT INTO email_otps (id, user_id, email, otp_hash, purpose, expires_at, attempts, max_attempts, used_at, invalidated_at, request_ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?)`,
  ).run(otpId, params.userId, params.email, otpHash, params.purpose, expiresAtIso, OTP_MAX_ATTEMPTS, params.requestIp, nowIso);

  return { otpId, code, expiresAtIso };
}

function invalidateOtpById(otpId: string) {
  db.prepare('UPDATE email_otps SET invalidated_at = ? WHERE id = ? AND used_at IS NULL').run(
    new Date().toISOString(),
    otpId,
  );
}

export async function createKohraApp(options?: {
  emailProvider?: EmailProviderAdapter;
  mountVite?: boolean;
}): Promise<Express> {
  const app = express();
  const emailProvider: EmailProviderAdapter = options?.emailProvider ?? new ResendEmailProvider();

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  const allowedOrigins = getAllowedOrigins();
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (allowedOrigins.has(origin) || origin.endsWith('.run.app'))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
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

    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      authMode,
      integrations: {
        weather: process.env.WEATHER_API_BASE_URL || 'Open-Meteo Weather & Forecast API',
        geocoding: process.env.GEOCODING_API_URL ? 'Open-Meteo Geocoding API (+ OSM PIN fallback)' : 'OpenStreetMap Nominatim (India)',
        routing: routingProvider,
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim() && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
        emailConfigured: emailProvider.isConfigured(),
        emailProvider: emailProvider.name,
        awsDynamoConfigured: Boolean(process.env.AWS_DYNAMODB_JOURNEYS_TABLE?.trim()),
        awsSnsConfigured: Boolean(process.env.AWS_SNS_TOPIC_ARN?.trim()),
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

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const id = crypto.randomUUID();
      const passwordHash = await hashPassword(password);
      const nowIso = new Date().toISOString();
      const cleanLang = SUPPORTED_BACKEND_LANGUAGES.has(preferredLanguage) ? preferredLanguage : 'en';

      db.prepare(
        `INSERT INTO users (id, full_name, email, password_hash, phone, privacy_consent, email_verified, preferred_language, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
      ).run(
        id,
        fullName.trim(),
        cleanEmail,
        passwordHash,
        typeof phone === 'string' && phone.trim() ? phone.trim() : null,
        cleanLang,
        nowIso,
        nowIso,
      );

      const requestIp = req.ip || req.socket.remoteAddress || 'unknown';
      const { otpId, code, expiresAtIso } = issueEmailOtp({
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
        invalidateOtpById(otpId);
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

  app.post('/api/auth/verify-email', authLimiter, (req, res) => {
    const { email, code } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanCode = typeof code === 'string' ? code.trim().replace(/\s+/g, '') : '';
    if (!cleanEmail || !/^\d{6}$/.test(cleanCode)) {
      res.status(400).json({ error: 'Valid email address and 6-digit numeric verification code are required.' });
      return;
    }

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail) as DbUser | undefined;
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    if (user.email_verified) {
      res.status(400).json({ error: 'This email address is already verified. Please sign in.' });
      return;
    }

    const otpRow = db
      .prepare(
        `SELECT * FROM email_otps
         WHERE user_id = ? AND purpose = 'email_verification'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(user.id) as DbEmailOtp | undefined;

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
      const nextAttempts = otpRow.attempts + 1;
      db.prepare('UPDATE email_otps SET attempts = ? WHERE id = ?').run(nextAttempts, otpRow.id);
      const remaining = Math.max(0, otpRow.max_attempts - nextAttempts);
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
    db.prepare('UPDATE email_otps SET used_at = ? WHERE id = ?').run(nowIso, otpRow.id);
    db.prepare(
      'UPDATE users SET email_verified = 1, verification_code_hash = NULL, verification_expires_at = NULL, updated_at = ? WHERE id = ?',
    ).run(nowIso, user.id);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as unknown as DbUser;
    const token = signSessionToken(updated);
    res.json({
      message: 'Email verified successfully.',
      token,
      user: sanitizePublicUser(updated),
      authMode: getAuthMode(),
    });
  });

  const handleResendVerification = async (req: Request, res: Response) => {
    const cleanEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail) as DbUser | undefined;
    if (!user) {
      res.status(404).json({ error: 'No account found for that email address.' });
      return;
    }
    if (user.email_verified) {
      res.status(400).json({ error: 'This email address is already verified. Please sign in.' });
      return;
    }

    const latestOtp = db
      .prepare(
        `SELECT created_at, invalidated_at FROM email_otps
         WHERE user_id = ? AND purpose = 'email_verification'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(user.id) as { created_at: string; invalidated_at: string | null } | undefined;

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

    const hourlyCount = countRecentOtpsForEmail(cleanEmail, 'email_verification', 60 * 60 * 1000);
    if (hourlyCount >= OTP_HOURLY_EMAIL_CAP) {
      res.status(429).json({
        error: 'Too many verification code requests for this email address. Please try again later.',
      });
      return;
    }

    const requestIp = req.ip || req.socket.remoteAddress || 'unknown';
    const { otpId, code, expiresAtIso } = issueEmailOtp({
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
      invalidateOtpById(otpId);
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
  };

  app.post('/api/auth/resend-verification', authLimiter, otpRequestLimiter, handleResendVerification);
  app.post('/api/auth/resend-code', authLimiter, otpRequestLimiter, handleResendVerification);

  app.post('/api/auth/login', authLimiter, async (req, res) => {
    const { email, password } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!cleanEmail || typeof password !== 'string' || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail) as DbUser | undefined;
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
  });

  const unknownResetTimestamps = new Map<string, number[]>();

  const handlePasswordResetRequest = async (req: Request, res: Response) => {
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

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail) as DbUser | undefined;
    if (!user) {
      // Mirror cooldown & hourly limits for unknown emails so behavior cannot be used to enumerate accounts
      const now = Date.now();
      const recent = (unknownResetTimestamps.get(cleanEmail) || []).filter((ts) => now - ts < 60 * 60 * 1000);
      const lastTs = recent[recent.length - 1];
      if (lastTs && now - lastTs < OTP_RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - lastTs)) / 1000);
        res.status(429).json({
          error: `Please wait ${retryAfterSeconds} second(s) before requesting another reset code.`,
          retryAfterSeconds,
        });
        return;
      }
      if (recent.length >= OTP_HOURLY_EMAIL_CAP) {
        res.status(429).json({
          error: 'Too many password reset requests for this email address. Please try again later.',
        });
        return;
      }
      recent.push(now);
      unknownResetTimestamps.set(cleanEmail, recent);

      res.json({
        message: 'If an account matches this email, a 6-digit reset code has been sent.',
        emailSent: true,
        expiresInSeconds: OTP_EXPIRY_MINUTES * 60,
        resendCooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
        authMode,
      });
      return;
    }

    const latestReset = db
      .prepare(
        `SELECT created_at, invalidated_at FROM email_otps
         WHERE user_id = ? AND purpose = 'password_reset'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(user.id) as { created_at: string; invalidated_at: string | null } | undefined;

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

    const hourlyCount = countRecentOtpsForEmail(cleanEmail, 'password_reset', 60 * 60 * 1000);
    if (hourlyCount >= OTP_HOURLY_EMAIL_CAP) {
      res.status(429).json({
        error: 'Too many password reset requests for this email address. Please try again later.',
      });
      return;
    }

    const requestIp = req.ip || req.socket.remoteAddress || 'unknown';
    const { otpId, code, expiresAtIso } = issueEmailOtp({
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
      invalidateOtpById(otpId);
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
  };

  app.post('/api/auth/forgot-password', authLimiter, otpRequestLimiter, handlePasswordResetRequest);
  app.post('/api/auth/resend-password-reset', authLimiter, otpRequestLimiter, handlePasswordResetRequest);

  app.post('/api/auth/verify-reset-code', authLimiter, (req, res) => {
    const { email, code } = req.body || {};
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanCode = typeof code === 'string' ? code.trim().replace(/\s+/g, '') : '';
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !/^\d{6}$/.test(cleanCode)) {
      res.status(400).json({ error: 'Valid email address and 6-digit reset code are required.' });
      return;
    }

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail) as DbUser | undefined;
    if (!user) {
      res.status(400).json({ error: 'Invalid or expired reset code.' });
      return;
    }

    const otpRow = db
      .prepare(
        `SELECT * FROM email_otps
         WHERE user_id = ? AND purpose = 'password_reset'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(user.id) as DbEmailOtp | undefined;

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
      const nextAttempts = otpRow.attempts + 1;
      db.prepare('UPDATE email_otps SET attempts = ? WHERE id = ?').run(nextAttempts, otpRow.id);
      const remaining = Math.max(0, otpRow.max_attempts - nextAttempts);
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
  });

  app.post('/api/auth/reset-password', authLimiter, async (req, res) => {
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

    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail) as DbUser | undefined;
    if (!user) {
      res.status(400).json({ error: 'Invalid or expired reset code.' });
      return;
    }

    const otpRow = db
      .prepare(
        `SELECT * FROM email_otps
         WHERE user_id = ? AND purpose = 'password_reset'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(user.id) as DbEmailOtp | undefined;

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
      const nextAttempts = otpRow.attempts + 1;
      db.prepare('UPDATE email_otps SET attempts = ? WHERE id = ?').run(nextAttempts, otpRow.id);
      const remaining = Math.max(0, otpRow.max_attempts - nextAttempts);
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
    const newHash = await hashPassword(newPassword);
    db.prepare('UPDATE email_otps SET used_at = ? WHERE id = ?').run(nowIso, otpRow.id);
    db.prepare(
      `UPDATE email_otps
       SET invalidated_at = ?
       WHERE user_id = ? AND purpose = 'password_reset' AND id != ? AND used_at IS NULL AND invalidated_at IS NULL`,
    ).run(nowIso, user.id, otpRow.id);
    db.prepare(
      `UPDATE users
       SET password_hash = ?, reset_code_hash = NULL, reset_expires_at = NULL, token_version = COALESCE(token_version, 1) + 1, updated_at = ?
       WHERE id = ?`,
    ).run(newHash, nowIso, user.id);

    res.json({ message: 'Your password has been successfully reset.' });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: sanitizePublicUser(req.authUser!), authMode: getAuthMode() });
  });

  app.patch('/api/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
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
    const nextEmailAlert = typeof alertEmailEnabled === 'boolean' ? (alertEmailEnabled ? 1 : 0) : u.alert_email_enabled;
    const nextInappAlert = typeof alertInappEnabled === 'boolean' ? (alertInappEnabled ? 1 : 0) : u.alert_inapp_enabled;
    const nextLang = SUPPORTED_BACKEND_LANGUAGES.has(preferredLanguage)
      ? preferredLanguage
      : u.preferred_language || 'en';

    db.prepare(
      `UPDATE users
       SET full_name = ?, phone = ?, default_travel_mode = ?, risk_alert_threshold = ?, alert_email_enabled = ?, alert_inapp_enabled = ?, preferred_language = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nextName, nextPhone, nextMode, nextThreshold, nextEmailAlert, nextInappAlert, nextLang, new Date().toISOString(), u.id);

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id) as unknown as DbUser;
    res.json({ user: sanitizePublicUser(updated) });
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

      db.prepare(
        `INSERT INTO journeys (
          id, user_id, title, origin_label, origin_lat, origin_lon,
          destination_label, destination_lat, destination_lon, travel_mode,
          departure_iso, distance_km, duration_min, route_geometry_json, route_provider,
          monitoring_enabled, monitor_interval_min, last_risk_score, last_risk_category,
          last_confidence_score, last_assessment_json, last_checked_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 60, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        user.id,
        cleanTitle,
        String(originLabel),
        oLat,
        oLon,
        String(destinationLabel),
        dLat,
        dLon,
        mode,
        depDate.toISOString(),
        route.distanceKm,
        route.durationMin,
        JSON.stringify(route.geometry),
        route.provider,
        assessment.risk_score,
        assessment.risk_category,
        assessment.confidence_score,
        JSON.stringify(assessment),
        nowIso,
        nowIso,
        nowIso,
      );

      db.prepare(
        `INSERT INTO assessments (id, journey_id, user_id, departure_iso, risk_score, risk_category, confidence_score, assessment_status, data_status, assessment_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        id,
        user.id,
        depDate.toISOString(),
        assessment.risk_score,
        assessment.risk_category,
        assessment.confidence_score,
        assessment.assessment_status,
        assessment.data_status,
        JSON.stringify(assessment),
        nowIso,
      );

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

  app.get('/api/journeys', requireAuth, (req: AuthenticatedRequest, res) => {
    const rows = db
      .prepare('SELECT * FROM journeys WHERE user_id = ? ORDER BY created_at DESC')
      .all(req.authUser!.id) as Array<any>;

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
  });

  app.get('/api/journeys/:journeyId', requireAuth, (req: AuthenticatedRequest, res) => {
    const r = db
      .prepare('SELECT * FROM journeys WHERE id = ? AND user_id = ?')
      .get(req.params.journeyId, req.authUser!.id) as any;
    if (!r) {
      res.status(404).json({ error: 'Journey not found.' });
      return;
    }
    const history = db
      .prepare('SELECT id, departure_iso, risk_score, risk_category, confidence_score, assessment_status, data_status, created_at FROM assessments WHERE journey_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 20')
      .all(r.id, req.authUser!.id);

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
  });

  app.delete('/api/journeys/:journeyId', requireAuth, (req: AuthenticatedRequest, res) => {
    const info = db
      .prepare('DELETE FROM journeys WHERE id = ? AND user_id = ?')
      .run(req.params.journeyId, req.authUser!.id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Journey not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.post('/api/journeys/:journeyId/assess', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const r = db
        .prepare('SELECT * FROM journeys WHERE id = ? AND user_id = ?')
        .get(req.params.journeyId, req.authUser!.id) as any;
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
        travelMode: r.travel_mode,
        departureIso: r.departure_iso,
      });

      const { assessment } = await assessRouteSegmentsWithEngine({
        segments: route.segments,
        travelMode: r.travel_mode,
      });

      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE journeys
         SET distance_km = ?, duration_min = ?, route_geometry_json = ?, last_risk_score = ?, last_risk_category = ?, last_confidence_score = ?, last_assessment_json = ?, last_checked_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(
        route.distanceKm,
        route.durationMin,
        JSON.stringify(route.geometry),
        assessment.risk_score,
        assessment.risk_category,
        assessment.confidence_score,
        JSON.stringify(assessment),
        nowIso,
        nowIso,
        r.id,
        req.authUser!.id,
      );

      db.prepare(
        `INSERT INTO assessments (id, journey_id, user_id, departure_iso, risk_score, risk_category, confidence_score, assessment_status, data_status, assessment_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        crypto.randomUUID(),
        r.id,
        req.authUser!.id,
        r.departure_iso,
        assessment.risk_score,
        assessment.risk_category,
        assessment.confidence_score,
        assessment.assessment_status,
        assessment.data_status,
        JSON.stringify(assessment),
        nowIso,
      );

      res.json({ route, assessment });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message || 'Re-assessment failed.' });
    }
  });

  app.get('/api/journeys/:journeyId/timeline', requireAuth, (req: AuthenticatedRequest, res) => {
    const r = db
      .prepare('SELECT last_assessment_json FROM journeys WHERE id = ? AND user_id = ?')
      .get(req.params.journeyId, req.authUser!.id) as any;
    if (!r) {
      res.status(404).json({ error: 'Journey not found.' });
      return;
    }
    const assessment = r.last_assessment_json ? JSON.parse(r.last_assessment_json) : null;
    res.json({ segments: assessment?.segments || [], assessment });
  });

  app.post('/api/journeys/:journeyId/monitor', requireAuth, async (req: AuthenticatedRequest, res) => {
    const r = db
      .prepare('SELECT * FROM journeys WHERE id = ? AND user_id = ?')
      .get(req.params.journeyId, req.authUser!.id) as any;
    if (!r) {
      res.status(404).json({ error: 'Journey not found.' });
      return;
    }
    const enabled = Boolean(req.body?.enabled);
    const intervalMin = typeof req.body?.intervalMin === 'number' ? Math.max(15, Math.min(360, req.body.intervalMin)) : 60;
    db.prepare('UPDATE journeys SET monitoring_enabled = ?, monitor_interval_min = ?, updated_at = ? WHERE id = ?').run(
      enabled ? 1 : 0,
      intervalMin,
      new Date().toISOString(),
      r.id,
    );

    let checkResult = null;
    if (enabled) {
      const updated = db.prepare('SELECT * FROM journeys WHERE id = ?').get(r.id);
      checkResult = await runMonitorCheckForJourney(updated);
    }

    res.json({ monitoringEnabled: enabled, monitorIntervalMin: intervalMin, checkResult });
  });

  app.post('/api/journeys/:journeyId/monitor/check', requireAuth, async (req: AuthenticatedRequest, res) => {
    const r = db
      .prepare('SELECT * FROM journeys WHERE id = ? AND user_id = ?')
      .get(req.params.journeyId, req.authUser!.id) as any;
    if (!r) {
      res.status(404).json({ error: 'Journey not found.' });
      return;
    }
    const result = await runMonitorCheckForJourney(r);
    res.json(result || { alertsCreated: 0 });
  });

  app.get('/api/journeys/:journeyId/alerts', requireAuth, (req: AuthenticatedRequest, res) => {
    const alerts = db
      .prepare('SELECT * FROM alerts WHERE journey_id = ? AND user_id = ? ORDER BY created_at DESC')
      .all(req.params.journeyId, req.authUser!.id);
    res.json({ alerts });
  });

  // ---------------- ALERTS ----------------
  app.get('/api/alerts', requireAuth, (req: AuthenticatedRequest, res) => {
    const alerts = db
      .prepare('SELECT * FROM alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(req.authUser!.id);
    res.json({ alerts });
  });

  app.post('/api/alerts/:alertId/read', requireAuth, (req: AuthenticatedRequest, res) => {
    db.prepare('UPDATE alerts SET is_read = 1 WHERE id = ? AND user_id = ?').run(
      req.params.alertId,
      req.authUser!.id,
    );
    res.json({ ok: true });
  });

  // ---------------- USER-REPORTED ROAD HAZARDS ----------------
  app.get('/api/hazards', (_req, res) => {
    const nowIso = new Date().toISOString();
    const rows = db
      .prepare(
        'SELECT id, user_id, category, severity, description, latitude, longitude, location_label, reported_at, expires_at FROM hazards WHERE expires_at > ? ORDER BY reported_at DESC LIMIT 100',
      )
      .all(nowIso);
    res.json({ hazards: rows });
  });

  app.post('/api/hazards', requireAuth, (req: AuthenticatedRequest, res) => {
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
    const cleanLabel = typeof locationLabel === 'string' && locationLabel.trim() ? locationLabel.trim() : `${lat.toFixed(3)}°N, ${lon.toFixed(3)}°E`;

    db.prepare(
      `INSERT INTO hazards (id, user_id, category, severity, description, latitude, longitude, location_label, reported_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, req.authUser!.id, category, severity, description.trim(), lat, lon, cleanLabel, reportedAt, expiresAt);

    res.status(201).json({
      hazard: {
        id,
        user_id: req.authUser!.id,
        category,
        severity,
        description: description.trim(),
        latitude: lat,
        longitude: lon,
        location_label: cleanLabel,
        reported_at: reportedAt,
        expires_at: expiresAt,
      },
    });
  });

  app.delete('/api/hazards/:hazardId', requireAuth, (req: AuthenticatedRequest, res) => {
    const info = db
      .prepare('DELETE FROM hazards WHERE id = ? AND user_id = ?')
      .run(req.params.hazardId, req.authUser!.id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Hazard report not found or not owned by your account.' });
      return;
    }
    res.json({ deleted: true });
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
  const app = await createKohraApp({ mountVite: true });
  startLocalMonitoringScheduler();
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
