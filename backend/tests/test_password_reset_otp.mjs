import assert from 'node:assert/strict';
import { generateSixDigitCode, hashOtp, verifyOtpHash, verifyPassword } from '../src/server/auth.ts';
import { db } from '../src/server/db.ts';
import { buildPasswordResetEmailContent } from '../src/server/integrations/emailProvider.ts';
import { createKohraApp } from '../../server.ts';

async function testPasswordResetEmailTemplateAndOtpCrypto() {
  console.log('1. Verifying Password Reset email template, XSS escaping & OTP HMAC hashing...');
  const rendered = buildPasswordResetEmailContent({
    to: 'traveler@example.com',
    fullName: 'Meera <script>alert(1)</script>',
    code: '738291',
    expiresMinutes: 10,
    baseUrl: 'https://kohrasaathi.example.com',
  });

  assert.equal(rendered.subject, 'Reset Your KOHRA SAATHI Password');
  assert.ok(rendered.html.includes('KOHRA SAATHI'));
  assert.ok(rendered.html.includes('738291'));
  assert.ok(rendered.html.includes('10 minutes'));
  assert.ok(/never share/i.test(rendered.html));
  assert.ok(/ignore this email/i.test(rendered.html));
  assert.ok(!rendered.html.includes('<script>alert(1)</script>'), 'Must escape user name in HTML');
  assert.ok(rendered.text.includes('738291'));
  assert.ok(/10 minutes/i.test(rendered.text));
  assert.ok(/ignore this email/i.test(rendered.text));

  const code = generateSixDigitCode();
  assert.match(code, /^\d{6}$/);
  const userId = 'user-otp-unit-test';
  const resetHash = hashOtp(code, userId, 'password_reset');
  const signupHash = hashOtp(code, userId, 'email_verification');
  assert.notEqual(resetHash, code);
  assert.notEqual(resetHash, signupHash, 'Purpose binding must differentiate signup vs password reset OTPs');
  assert.equal(verifyOtpHash(code, userId, 'password_reset', resetHash), true);
  assert.equal(verifyOtpHash(code, userId, 'email_verification', resetHash), false);
  assert.equal(verifyOtpHash('000000', userId, 'password_reset', resetHash), false);
}

async function testUnconfiguredAndFailingEmailProviders() {
  console.log('2. Testing Resend unconfigured (503) and provider rejection (502 + OTP invalidation)...');
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const email = `reset_fail_${suffix}@example.com`;

  // Setup: register & verify a user using a working mock provider first
  const okProvider = {
    name: 'resend',
    isConfigured: () => true,
    async sendVerificationOtp(p) {
      this._lastSignupOtp = p.code;
      return { messageId: 'signup_ok', provider: 'resend' };
    },
    async sendPasswordResetOtp() {
      return { messageId: 'unused', provider: 'resend' };
    },
  };

  const setupApp = await createKohraApp({ emailProvider: okProvider, mountVite: false });
  const setupSrv = await new Promise((resolve) => {
    const s = setupApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  const setupBase = `http://127.0.0.1:${setupSrv.address().port}`;

  try {
    const reg = await fetch(`${setupBase}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Reset Failure User',
        email,
        password: 'OldPassword!2026',
        confirmPassword: 'OldPassword!2026',
        privacyConsent: true,
      }),
    });
    assert.equal(reg.status, 201);
    const ver = await fetch(`${setupBase}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: okProvider._lastSignupOtp }),
    });
    assert.equal(ver.status, 200);
  } finally {
    await new Promise((resolve) => setupSrv.close(resolve));
  }

  // Case A: Unconfigured Resend -> 503 EMAIL_DELIVERY_FAILED, no OTP created
  const unconfiguredProvider = {
    name: 'resend',
    isConfigured: () => false,
    async sendVerificationOtp() {
      throw new Error('Not configured');
    },
    async sendPasswordResetOtp() {
      throw new Error('Password reset email delivery is not configured on the server.');
    },
  };
  const appUnconf = await createKohraApp({ emailProvider: unconfiguredProvider, mountVite: false });
  const srvUnconf = await new Promise((resolve) => {
    const s = appUnconf.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUnconf = `http://127.0.0.1:${srvUnconf.address().port}`;

  try {
    const res503 = await fetch(`${baseUnconf}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(res503.status, 503);
    const body503 = await res503.json();
    assert.equal(body503.code, 'EMAIL_DELIVERY_FAILED');
    assert.equal(body503.emailSent, false);
    const otpCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM email_otps WHERE email = ? AND purpose = 'password_reset'")
      .get(email);
    assert.equal(otpCount.cnt, 0);
  } finally {
    await new Promise((resolve) => srvUnconf.close(resolve));
  }

  // Case B: Configured Resend rejects sender / API -> 502 EMAIL_DELIVERY_FAILED and OTP invalidated immediately
  const rejectingProvider = {
    name: 'resend',
    isConfigured: () => true,
    async sendVerificationOtp() {
      throw new Error('Unused');
    },
    async sendPasswordResetOtp(params) {
      this._attemptedCode = params.code;
      throw new Error('Email provider rejected the sender address or domain. Please verify EMAIL_FROM in Resend and try again.');
    },
  };
  const appReject = await createKohraApp({ emailProvider: rejectingProvider, mountVite: false });
  const srvReject = await new Promise((resolve) => {
    const s = appReject.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseReject = `http://127.0.0.1:${srvReject.address().port}`;

  try {
    const res502 = await fetch(`${baseReject}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(res502.status, 502);
    const body502 = await res502.json();
    assert.equal(body502.code, 'EMAIL_DELIVERY_FAILED');
    assert.equal(body502.emailSent, false);

    // Confirm failed OTP was invalidated in DB and cannot be used to reset password
    const row = db
      .prepare("SELECT invalidated_at FROM email_otps WHERE email = ? AND purpose = 'password_reset' ORDER BY created_at DESC LIMIT 1")
      .get(email);
    assert.ok(row?.invalidated_at, 'Failed delivery OTP must be invalidated immediately');

    const tryUseFailedOtp = await fetch(`${baseReject}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        code: rejectingProvider._attemptedCode,
        newPassword: 'NewPassword!2026',
        confirmPassword: 'NewPassword!2026',
      }),
    });
    assert.equal(tryUseFailedOtp.status, 400);
  } finally {
    db.prepare('DELETE FROM users WHERE email = ?').run(email);
    await new Promise((resolve) => srvReject.close(resolve));
  }
}

async function testFullPasswordResetLifecycle() {
  console.log('3. Testing full Password Reset OTP lifecycle, cross-purpose isolation, lockouts & session invalidation...');
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const email = `reset_flow_${suffix}@example.com`;
  const unknownEmail = `unknown_privacy_${suffix}@example.com`;
  const initialPassword = 'OldWinter!2026';
  const nextPassword = 'NewWinter!2027';

  const signupOtps = [];
  const resetOtps = [];
  const mockProvider = {
    name: 'resend',
    isConfigured: () => true,
    async sendVerificationOtp(params) {
      signupOtps.push(params.code);
      return { messageId: `signup_${signupOtps.length}`, provider: 'resend' };
    },
    async sendPasswordResetOtp(params) {
      const rendered = buildPasswordResetEmailContent(params);
      assert.equal(rendered.subject, 'Reset Your KOHRA SAATHI Password');
      resetOtps.push({ ...params, rendered });
      return { messageId: `reset_${resetOtps.length}`, provider: 'resend' };
    },
  };

  const app = await createKohraApp({ emailProvider: mockProvider, mountVite: false });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;

  try {
    // Register & verify user
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Vikram Singh',
        email,
        password: initialPassword,
        confirmPassword: initialPassword,
        privacyConsent: true,
      }),
    });
    assert.equal(reg.status, 201);
    const signupOtp = signupOtps[0];

    const verify = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: signupOtp }),
    });
    assert.equal(verify.status, 200);
    const { token: preResetToken } = await verify.json();
    assert.ok(preResetToken);

    // Verify pre-reset session works
    const meBefore = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${preResetToken}` },
    });
    assert.equal(meBefore.status, 200);

    // 1. Unknown email privacy response vs registered email response
    const unknownRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: unknownEmail }),
    });
    assert.equal(unknownRes.status, 200);
    const unknownJson = await unknownRes.json();

    const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(forgotRes.status, 200);
    const forgotJson = await forgotRes.json();

    assert.equal(unknownJson.message, forgotJson.message, 'Unknown email must return identical privacy message');
    assert.equal(forgotJson.emailSent, true);
    assert.equal(forgotJson.expiresInSeconds, 600);
    assert.equal(forgotJson.resendCooldownSeconds, 60);
    assert.equal(resetOtps.length, 1);

    const otp1 = resetOtps[0].code;
    assert.match(otp1, /^\d{6}$/);
    assert.ok(!JSON.stringify(forgotJson).includes(otp1), 'OTP must never be returned by API');

    // Verify plaintext OTP is NOT stored in DB
    const dbOtp1 = db
      .prepare("SELECT * FROM email_otps WHERE email = ? AND purpose = 'password_reset' ORDER BY created_at DESC LIMIT 1")
      .get(email);
    assert.ok(dbOtp1);
    assert.notEqual(dbOtp1.otp_hash, otp1);
    assert.equal(dbOtp1.otp_hash.length, 64);

    // 2. Signup verification OTP must be REJECTED by password-reset endpoints
    const crossPurposeVerify = await fetch(`${baseUrl}/api/auth/verify-reset-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: signupOtp === otp1 ? '999998' : signupOtp }),
    });
    assert.equal(crossPurposeVerify.status, 400);

    const crossPurposeReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        code: signupOtp === otp1 ? '999998' : signupOtp,
        newPassword: nextPassword,
        confirmPassword: nextPassword,
      }),
    });
    assert.equal(crossPurposeReset.status, 400);

    // Reset attempts counter cleanly after testing wrong cross-purpose code
    db.prepare('UPDATE email_otps SET attempts = 0 WHERE id = ?').run(dbOtp1.id);

    // 3. Resend cooldown (within 60s -> 429) on POST /api/auth/resend-password-reset
    const cooldownRes = await fetch(`${baseUrl}/api/auth/resend-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(cooldownRes.status, 429);
    const cooldownJson = await cooldownRes.json();
    assert.ok(cooldownJson.retryAfterSeconds > 0);

    // 4. Duplicate reset request after cooldown -> invalidates otp1 and issues otp2
    db.prepare('UPDATE email_otps SET created_at = ? WHERE id = ?').run(
      new Date(Date.now() - 65 * 1000).toISOString(),
      dbOtp1.id,
    );
    const resendRes = await fetch(`${baseUrl}/api/auth/resend-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(resendRes.status, 200);
    assert.equal(resetOtps.length, 2);
    const otp2 = resetOtps[1].code;

    const dbOtp1After = db.prepare('SELECT invalidated_at FROM email_otps WHERE id = ?').get(dbOtp1.id);
    assert.ok(dbOtp1After.invalidated_at, 'Previous reset OTP must be invalidated when new reset OTP is issued');

    // Old otp1 can no longer be used (if different from otp2)
    if (otp1 !== otp2) {
      const staleOtpTry = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code: otp1, newPassword: nextPassword, confirmPassword: nextPassword }),
      });
      assert.equal(staleOtpTry.status, 400);
      // Reset attempts on dbOtp2 for upcoming lockout test
      const dbOtp2Temp = db
        .prepare("SELECT id FROM email_otps WHERE email = ? AND purpose = 'password_reset' ORDER BY created_at DESC LIMIT 1")
        .get(email);
      db.prepare('UPDATE email_otps SET attempts = 0 WHERE id = ?').run(dbOtp2Temp.id);
    }

    // 5. Five-attempt limit lockout
    const wrongCode = otp2 === '000000' ? '111111' : '000000';
    for (let attempt = 1; attempt <= 5; attempt++) {
      const res = await fetch(`${baseUrl}/api/auth/verify-reset-code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code: wrongCode }),
      });
      const json = await res.json();
      if (attempt < 5) {
        assert.equal(res.status, 400);
        assert.equal(json.attemptsRemaining, 5 - attempt);
      } else {
        assert.equal(res.status, 429);
        assert.equal(json.maxAttemptsReached, true);
        assert.equal(json.attemptsRemaining, 0);
      }
    }

    // Even valid otp2 is now locked out -> 429
    const lockedOutRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: otp2, newPassword: nextPassword, confirmPassword: nextPassword }),
    });
    assert.equal(lockedOutRes.status, 429);

    // 6. Expired reset OTP rejected
    const dbOtp2 = db
      .prepare("SELECT id FROM email_otps WHERE email = ? AND purpose = 'password_reset' ORDER BY created_at DESC LIMIT 1")
      .get(email);
    db.prepare('UPDATE email_otps SET created_at = ? WHERE id = ?').run(
      new Date(Date.now() - 65 * 1000).toISOString(),
      dbOtp2.id,
    );
    const resendForExpiry = await fetch(`${baseUrl}/api/auth/resend-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(resendForExpiry.status, 200);
    const otp3 = resetOtps[2].code;

    const dbOtp3 = db
      .prepare("SELECT id FROM email_otps WHERE email = ? AND purpose = 'password_reset' ORDER BY created_at DESC LIMIT 1")
      .get(email);
    db.prepare('UPDATE email_otps SET expires_at = ? WHERE id = ?').run(
      new Date(Date.now() - 1000).toISOString(),
      dbOtp3.id,
    );

    const expiredRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: otp3, newPassword: nextPassword, confirmPassword: nextPassword }),
    });
    assert.equal(expiredRes.status, 400);
    assert.equal((await expiredRes.json()).expired, true);

    // 7. Issue fresh OTP, verify via Screen 2 endpoint, then reset password via Screen 3 endpoint
    db.prepare('UPDATE email_otps SET created_at = ? WHERE id = ?').run(
      new Date(Date.now() - 65 * 1000).toISOString(),
      dbOtp3.id,
    );
    const resendFinal = await fetch(`${baseUrl}/api/auth/resend-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    assert.equal(resendFinal.status, 200);
    const otp4 = resetOtps[3].code;

    const checkCodeRes = await fetch(`${baseUrl}/api/auth/verify-reset-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code: otp4 }),
    });
    assert.equal(checkCodeRes.status, 200);
    assert.equal((await checkCodeRes.json()).valid, true);

    const resetSuccessRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        code: otp4,
        newPassword: nextPassword,
        confirmPassword: nextPassword,
      }),
    });
    assert.equal(resetSuccessRes.status, 200);
    const resetSuccessJson = await resetSuccessRes.json();
    assert.equal(resetSuccessJson.message, 'Your password has been successfully reset.');

    // Verify password hash in DB uses scrypt salt:hash and verifies against new password
    const updatedUserRow = db.prepare('SELECT password_hash, token_version FROM users WHERE email = ?').get(email);
    assert.ok(updatedUserRow.password_hash.includes(':'));
    assert.equal(await verifyPassword(nextPassword, updatedUserRow.password_hash), true);
    assert.equal(await verifyPassword(initialPassword, updatedUserRow.password_hash), false);
    assert.ok(updatedUserRow.token_version >= 2);

    // 8. Reused reset OTP must fail
    const reuseRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        code: otp4,
        newPassword: 'AnotherPassword!2028',
        confirmPassword: 'AnotherPassword!2028',
      }),
    });
    assert.equal(reuseRes.status, 400);

    // 9. Pre-reset session token must now be invalidated (401)
    const meAfter = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${preResetToken}` },
    });
    assert.equal(meAfter.status, 401);

    // 10. Old password login fails (401); new password login succeeds (200) and gives working session
    const oldLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: initialPassword }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: nextPassword }),
    });
    assert.equal(newLogin.status, 200);
    const { token: postResetToken } = await newLogin.json();
    assert.ok(postResetToken);

    const mePostReset = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${postResetToken}` },
    });
    assert.equal(mePostReset.status, 200);

    console.log('   All Password Reset OTP security, privacy & session invalidation tests passed!');
  } finally {
    db.prepare('DELETE FROM users WHERE email = ?').run(email);
    await new Promise((resolve) => srv.close(resolve));
  }
}

async function main() {
  await testPasswordResetEmailTemplateAndOtpCrypto();
  await testUnconfiguredAndFailingEmailProviders();
  await testFullPasswordResetLifecycle();
  console.log('All Password Reset OTP tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
