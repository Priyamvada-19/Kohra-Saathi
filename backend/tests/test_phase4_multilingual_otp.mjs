import assert from 'node:assert/strict';
import { SUPPORTED_LANGUAGES } from '../../src/i18n/languages.ts';
import { en } from '../../src/i18n/locales/en.ts';
import { hi } from '../../src/i18n/locales/hi.ts';
import { or } from '../../src/i18n/locales/or.ts';
import { bn } from '../../src/i18n/locales/bn.ts';
import { ta } from '../../src/i18n/locales/ta.ts';
import { te } from '../../src/i18n/locales/te.ts';
import { mr } from '../../src/i18n/locales/mr.ts';
import { gu } from '../../src/i18n/locales/gu.ts';
import { kn } from '../../src/i18n/locales/kn.ts';
import { ml } from '../../src/i18n/locales/ml.ts';
import { formatDuration, formatIST, formatNumber, formatVisibility } from '../../src/utils/riskStyles.ts';
import { signSessionToken } from '../src/server/auth.ts';
import { db } from '../src/server/db.ts';
import { buildVerificationEmailContent } from '../src/server/integrations/emailProvider.ts';
import { buildGroundedAdvisorContext } from '../src/server/integrations/geminiAdvisor.ts';
import { createKohraApp } from '../../server.ts';

function flattenKeys(obj, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenKeys(v, key));
    } else {
      out[key] = v;
    }
  }
  return out;
}

function extractVars(str) {
  const matches = String(str).match(/\{\{[^}]+\}\}/g) || [];
  return matches.sort();
}

async function testMultilingualParityAndFormatting() {
  console.log('1. Checking 10-language dictionary key parity, interpolations, and Intl IST formatting...');
  const locales = { en, hi, or, bn, ta, te, mr, gu, kn, ml };
  assert.equal(SUPPORTED_LANGUAGES.length, 10);

  const enFlat = flattenKeys(en);
  const enKeys = Object.keys(enFlat);
  assert.ok(enKeys.length >= 180, `Expected comprehensive dictionary, got ${enKeys.length} keys`);

  for (const lang of SUPPORTED_LANGUAGES) {
    const dict = locales[lang.code];
    assert.ok(dict, `Missing locale dictionary for ${lang.code}`);
    const flat = flattenKeys(dict);

    for (const key of enKeys) {
      assert.ok(
        typeof flat[key] === 'string' && flat[key].trim().length > 0,
        `Missing or empty translation for ${lang.code}:${key}`,
      );
      assert.deepEqual(
        extractVars(flat[key]),
        extractVars(enFlat[key]),
        `Interpolation placeholder mismatch in ${lang.code}:${key}`,
      );
    }

    // Verify Intl locale-aware formatting across all 10 locales
    const ist = formatIST('2026-12-17T01:00:00.000Z', lang.code, 'Unavailable');
    assert.ok(ist.includes('IST'), `Expected IST in formatted date for ${lang.code}: ${ist}`);
    const vis = formatVisibility(350, lang.code, 'Unavailable');
    assert.ok(vis.length > 0);
    const dur = formatDuration(145, lang.code);
    assert.ok(dur.length > 0);
    const num = formatNumber(42.5, lang.code, 1);
    assert.ok(num.length > 0);
  }
  console.log(`   All 10 locales verified across ${enKeys.length} keys each!`);
}

async function testEmailTemplatesAndGeminiLocalization() {
  console.log('2. Verifying verification email content, XSS escaping & Gemini locale context...');
  const rendered = buildVerificationEmailContent({
    to: 'traveler@example.com',
    fullName: 'Aarav <script>alert(1)</script>',
    code: '492817',
    expiresMinutes: 10,
    baseUrl: 'https://kohrasaathi.example.com',
  });
  assert.equal(rendered.subject, 'Verify Your KOHRA SAATHI Account');
  assert.ok(rendered.html.includes('KOHRA SAATHI'));
  assert.ok(rendered.html.includes('492817'));
  assert.ok(rendered.html.includes('10 minutes'));
  assert.ok(!rendered.html.includes('<script>alert(1)</script>'), 'HTML injection must be escaped');
  assert.ok(rendered.text.includes('492817'));

  const ctx = buildGroundedAdvisorContext({
    journeyTitle: 'Delhi to Agra',
    travelMode: 'car',
    departureIso: '2026-12-17T01:00:00Z',
    distanceKm: 210,
    durationMin: 180,
    assessment: {
      assessment_status: 'complete',
      risk_score: 64,
      risk_category: 'High',
      confidence_score: 85,
      segments: [],
    },
  });
  assert.equal(ctx.assessmentSummary.risk_score, 64);
  assert.equal(ctx.assessmentSummary.confidence_score, 85);
}

async function testEmailOtpSecurityAndFlows() {
  console.log('3. Testing Real Email OTP security rules, failure handling, rate limits & DB persistence...');

  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const failEmail = `fail_delivery_${suffix}@example.com`;
  const testEmail = `otp_user_${suffix}@example.com`;

  // Part A: Unconfigured / failing EmailProviderAdapter MUST NOT falsely claim delivery
  const failingProvider = {
    name: 'resend',
    isConfigured: () => false,
    async sendVerificationOtp() {
      throw new Error('Email verification service is not configured on the server (missing RESEND_API_KEY or EMAIL_FROM).');
    },
    async sendPasswordResetOtp() {
      throw new Error('Not configured');
    },
  };

  const failApp = await createKohraApp({ emailProvider: failingProvider, mountVite: false });
  const failServer = await new Promise((resolve) => {
    const srv = failApp.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const failBase = `http://127.0.0.1:${failServer.address().port}`;

  try {
    const failHealth = await (await fetch(`${failBase}/api/health`)).json();
    assert.equal(failHealth.integrations.emailConfigured, false);
    assert.equal(failHealth.integrations.emailProvider, 'resend');

    const failReg = await fetch(`${failBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Pending Delivery User',
        email: failEmail,
        password: 'WinterFog!2026',
        confirmPassword: 'WinterFog!2026',
        privacyConsent: true,
        preferredLanguage: 'hi',
      }),
    });
    assert.equal(failReg.status, 503);
    const failJson = await failReg.json();
    assert.equal(failJson.code, 'EMAIL_DELIVERY_FAILED');
    assert.equal(failJson.emailSent, false);
    assert.equal(failJson.pendingVerification, true);
    assert.equal(failJson.devVerificationCode, undefined);

    const pendingLogin = await fetch(`${failBase}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: failEmail, password: 'WinterFog!2026' }),
    });
    assert.equal(pendingLogin.status, 403);
  } finally {
    await new Promise((resolve) => failServer.close(resolve));
  }

  // Part B: Working EmailProviderAdapter full security lifecycle
  const captured = [];
  const mockProvider = {
    name: 'resend',
    isConfigured: () => true,
    async sendVerificationOtp(params) {
      const rendered = buildVerificationEmailContent(params);
      assert.equal(rendered.subject, 'Verify Your KOHRA SAATHI Account');
      captured.push({ ...params, rendered });
      return { messageId: `msg_${captured.length}`, provider: 'resend' };
    },
    async sendPasswordResetOtp(params) {
      captured.push({ ...params, reset: true });
      return { messageId: `msg_${captured.length}`, provider: 'resend' };
    },
  };

  const app = await createKohraApp({ emailProvider: mockProvider, mountVite: false });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Register user with preferredLanguage: 'hi'
    const regResp = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Priya Nair',
        email: testEmail,
        password: 'WinterFog!2026',
        confirmPassword: 'WinterFog!2026',
        privacyConsent: true,
        preferredLanguage: 'hi',
      }),
    });
    assert.equal(regResp.status, 201);
    const regJson = await regResp.json();
    assert.equal(regJson.emailSent, true);
    assert.equal(regJson.requiresVerification, true);
    assert.equal(regJson.expiresInSeconds, 600);
    assert.equal(regJson.resendCooldownSeconds, 60);
    assert.equal(regJson.devVerificationCode, undefined);

    const firstOtp = captured[0].code;
    assert.match(firstOtp, /^\d{6}$/);
    assert.ok(!JSON.stringify(regJson).includes(firstOtp), 'OTP must never appear in HTTP response');

    // Verify DB stores HMAC hash, NOT plaintext code
    const otpRow1 = db
      .prepare("SELECT * FROM email_otps WHERE email = ? AND purpose = 'email_verification' ORDER BY created_at DESC LIMIT 1")
      .get(testEmail);
    assert.ok(otpRow1);
    assert.notEqual(otpRow1.otp_hash, firstOtp);
    assert.equal(otpRow1.otp_hash.length, 64);

    // 2. Duplicate registration rejected with 409
    const dupResp = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Priya Duplicate',
        email: testEmail,
        password: 'WinterFog!2026',
        confirmPassword: 'WinterFog!2026',
        privacyConsent: true,
      }),
    });
    assert.equal(dupResp.status, 409);

    // 3. Unverified login rejected with 403
    const unverifiedLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: 'WinterFog!2026' }),
    });
    assert.equal(unverifiedLogin.status, 403);

    // 4. Unverified JWT rejected by requireAuth middleware
    const userRow = db.prepare('SELECT id, email FROM users WHERE email = ?').get(testEmail);
    const unverifiedToken = signSessionToken({ id: userRow.id, email: userRow.email });
    const meUnverified = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${unverifiedToken}` },
    });
    assert.equal(meUnverified.status, 403);

    // 5. Resend cooldown enforced (< 60s -> 429)
    const cooldownResp = await fetch(`${baseUrl}/api/auth/resend-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail }),
    });
    assert.equal(cooldownResp.status, 429);
    const cooldownJson = await cooldownResp.json();
    assert.ok(cooldownJson.retryAfterSeconds > 0);

    // 6. Advance cooldown window -> resend invalidates previous OTP & issues new OTP
    db.prepare('UPDATE email_otps SET created_at = ? WHERE id = ?').run(
      new Date(Date.now() - 65 * 1000).toISOString(),
      otpRow1.id,
    );
    const resendResp = await fetch(`${baseUrl}/api/auth/resend-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail }),
    });
    assert.equal(resendResp.status, 200);
    const secondOtp = captured[1].code;
    assert.match(secondOtp, /^\d{6}$/);

    // Old OTP is invalidated in DB
    const oldOtpReloaded = db.prepare('SELECT invalidated_at FROM email_otps WHERE id = ?').get(otpRow1.id);
    assert.ok(oldOtpReloaded.invalidated_at);

    // 7. Max 5 wrong verification attempts lockout
    const wrongOtp = secondOtp === '000000' ? '111111' : '000000';
    for (let i = 1; i <= 5; i++) {
      const badTry = await fetch(`${baseUrl}/api/auth/verify-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: testEmail, code: wrongOtp }),
      });
      const badJson = await badTry.json();
      if (i < 5) {
        assert.equal(badTry.status, 400);
        assert.equal(badJson.attemptsRemaining, 5 - i);
      } else {
        assert.equal(badTry.status, 429);
        assert.equal(badJson.maxAttemptsReached, true);
        assert.equal(badJson.attemptsRemaining, 0);
      }
    }

    // Even the real secondOtp is now locked out!
    const lockedGoodTry = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, code: secondOtp }),
    });
    assert.equal(lockedGoodTry.status, 429);

    // 8. Resend fresh OTP, test expiration (10-min window)
    const otpRow2 = db
      .prepare("SELECT id FROM email_otps WHERE email = ? AND purpose = 'email_verification' ORDER BY created_at DESC LIMIT 1")
      .get(testEmail);
    db.prepare('UPDATE email_otps SET created_at = ? WHERE id = ?').run(
      new Date(Date.now() - 65 * 1000).toISOString(),
      otpRow2.id,
    );
    const resend2 = await fetch(`${baseUrl}/api/auth/resend-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail }),
    });
    assert.equal(resend2.status, 200);
    const thirdOtp = captured[2].code;

    const otpRow3 = db
      .prepare("SELECT id FROM email_otps WHERE email = ? AND purpose = 'email_verification' ORDER BY created_at DESC LIMIT 1")
      .get(testEmail);
    db.prepare('UPDATE email_otps SET expires_at = ? WHERE id = ?').run(
      new Date(Date.now() - 1000).toISOString(),
      otpRow3.id,
    );
    const expiredVerify = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, code: thirdOtp }),
    });
    assert.equal(expiredVerify.status, 400);
    assert.equal((await expiredVerify.json()).expired, true);

    // 9. Resend valid OTP and verify once
    db.prepare('UPDATE email_otps SET created_at = ? WHERE id = ?').run(
      new Date(Date.now() - 65 * 1000).toISOString(),
      otpRow3.id,
    );
    const resend3 = await fetch(`${baseUrl}/api/auth/resend-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail }),
    });
    assert.equal(resend3.status, 200);
    const fourthOtp = captured[3].code;

    const verifyOk = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, code: fourthOtp }),
    });
    assert.equal(verifyOk.status, 200);
    const verifyJson = await verifyOk.json();
    assert.ok(verifyJson.token);
    assert.equal(verifyJson.user.emailVerified, true);
    assert.equal(verifyJson.user.preferredLanguage, 'hi');

    // One-time reuse attempt must fail
    const reuseAttempt = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, code: fourthOtp }),
    });
    assert.equal(reuseAttempt.status, 400);

    // 10. Language persistence via PATCH /api/auth/profile + GET /api/auth/me
    const patchProf = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${verifyJson.token}` },
      body: JSON.stringify({ preferredLanguage: 'ta' }),
    });
    assert.equal(patchProf.status, 200);
    assert.equal((await patchProf.json()).user.preferredLanguage, 'ta');

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${verifyJson.token}` },
    });
    assert.equal(meRes.status, 200);
    assert.equal((await meRes.json()).user.preferredLanguage, 'ta');

    // 11. Localized Gemini AI Advisor response (locale: 'hi') preserves deterministic risk score
    const advHi = await fetch(`${baseUrl}/api/advisor/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${verifyJson.token}` },
      body: JSON.stringify({
        journeyTitle: 'New Delhi to Agra',
        travelMode: 'car',
        departureIso: '2026-12-17T00:30:00.000Z',
        distanceKm: 210,
        durationMin: 180,
        locale: 'hi',
        assessment: {
          assessment_status: 'complete',
          risk_score: 67,
          risk_category: 'High',
          confidence_score: 88,
          data_status: 'Open-Meteo Hourly Forecast',
          segments: [],
        },
        question: 'मेरा जोखिम स्कोर क्या है?',
      }),
    });
    assert.equal(advHi.status, 200);
    const advHiJson = await advHi.json();
    assert.equal(advHiJson.locale, 'hi');
    assert.ok(advHiJson.answer && advHiJson.answer.includes('67'), 'Localized Gemini answer must preserve exact risk score 67');
    console.log(`   Localized Gemini (hi) OK (${advHiJson.answer.length} chars)`);

    console.log('   All Email OTP security & persistence checks passed!');
  } finally {
    db.prepare('DELETE FROM users WHERE email IN (?, ?)').run(failEmail, testEmail);
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  await testMultilingualParityAndFormatting();
  await testEmailTemplatesAndGeminiLocalization();
  await testEmailOtpSecurityAndFlows();
  console.log('All Phase 4 multilingual & Email OTP tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
