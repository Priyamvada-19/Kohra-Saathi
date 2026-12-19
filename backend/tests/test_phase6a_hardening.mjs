import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { validateAuthSecrets } from '../src/server/auth.ts';
import { createKohraApp, isOriginAllowed, parseAllowedOrigins } from '../../server.ts';
import { api, buildApiUrl, setAuthToken } from '../../src/services/api.ts';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function runServerSubprocess(extraEnv, waitForListeningMs = 6000) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      DOTENV_CONFIG_PATH: '/dev/null',
      ...extraEnv,
    };

    const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
      cwd: path.resolve(process.cwd()),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.includes('KOHRA SAATHI server listening on')) {
        child.kill('SIGTERM');
        finish({ code: 0, stdout, stderr, started: true });
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('close', (code) => {
      finish({ code: code ?? 1, stdout, stderr, started: false });
    });

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ code: -1, stdout, stderr, started: false, timedOut: true });
    }, waitForListeningMs);
  });
}

async function withEnv(overrides, fn) {
  const previous = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined;
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(previous)) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
}

async function testProductionSecretsValidation() {
  console.log('1. Testing production startup fails when SESSION_SECRET is missing...');
  await withEnv(
    {
      NODE_ENV: 'production',
      SESSION_SECRET: undefined,
      OTP_HMAC_SECRET: 'prod-otp-secret-value-for-test-123456',
    },
    async () => {
      assert.throws(() => validateAuthSecrets(), /SESSION_SECRET/);
      await assert.rejects(() => createKohraApp({ mountVite: false }), /SESSION_SECRET/);
    },
  );

  const subMissingSession = await runServerSubprocess({
    NODE_ENV: 'production',
    PORT: String(await getFreePort()),
    SESSION_SECRET: '',
    OTP_HMAC_SECRET: 'prod-otp-secret-value-for-test-123456',
  });
  assert.equal(subMissingSession.started, false);
  assert.notEqual(subMissingSession.code, 0);
  assert.match(subMissingSession.stderr, /SESSION_SECRET/);
  assert.ok(!subMissingSession.stderr.includes('prod-otp-secret-value-for-test-123456'), 'Logs must never expose secret values');

  console.log('2. Testing production startup fails when OTP_HMAC_SECRET is missing...');
  await withEnv(
    {
      NODE_ENV: 'production',
      SESSION_SECRET: 'prod-session-secret-value-for-test-123456',
      OTP_HMAC_SECRET: undefined,
    },
    async () => {
      assert.throws(() => validateAuthSecrets(), /OTP_HMAC_SECRET/);
      await assert.rejects(() => createKohraApp({ mountVite: false }), /OTP_HMAC_SECRET/);
    },
  );

  const subMissingOtp = await runServerSubprocess({
    NODE_ENV: 'production',
    PORT: String(await getFreePort()),
    SESSION_SECRET: 'prod-session-secret-value-for-test-123456',
    OTP_HMAC_SECRET: '',
  });
  assert.equal(subMissingOtp.started, false);
  assert.notEqual(subMissingOtp.code, 0);
  assert.match(subMissingOtp.stderr, /OTP_HMAC_SECRET/);
  assert.ok(!subMissingOtp.stderr.includes('prod-session-secret-value-for-test-123456'), 'Logs must never expose secret values');

  console.log('3. Testing production startup succeeds when both secrets and custom PORT are configured...');
  const customPort = await getFreePort();
  const subSuccess = await runServerSubprocess({
    NODE_ENV: 'production',
    PORT: String(customPort),
    SESSION_SECRET: 'prod-session-secret-value-for-test-123456',
    OTP_HMAC_SECRET: 'prod-otp-secret-value-for-test-123456',
  });
  assert.equal(subSuccess.started, true, `Expected production server to start, stderr: ${subSuccess.stderr}`);
  assert.ok(subSuccess.stdout.includes(`:${customPort}`));

  await withEnv(
    {
      NODE_ENV: 'production',
      SESSION_SECRET: 'prod-session-secret-value-for-test-123456',
      OTP_HMAC_SECRET: 'prod-otp-secret-value-for-test-123456',
      ALLOWED_ORIGINS: 'https://main.d1234abcd.amplifyapp.com, https://kohrasaathi.in',
      APP_URL: 'https://portal.kohrasaathi.in',
      APP_BASE_URL: 'https://base.kohrasaathi.in',
      AWS_COGNITO_USER_POOL_ID: 'ap-south-1_dummy',
      AWS_COGNITO_CLIENT_ID: 'dummy-client',
      AWS_DYNAMODB_JOURNEYS_TABLE: 'dummy-table',
      AWS_SNS_TOPIC_ARN: 'arn:aws:sns:ap-south-1:123456789012:dummy',
      GEMINI_API_KEY: 'secret-gemini-key-should-not-leak',
      RESEND_API_KEY: 're_secret_should_not_leak',
      EMAIL_FROM: 'KOHRA SAATHI <noreply@kohrasaathi.in>',
    },
    async () => {
      const app = await createKohraApp({ mountVite: false });
      const srv = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const baseUrl = `http://127.0.0.1:${srv.address().port}`;
      try {
        console.log('4. Testing CORS accepts configured origins and handles OPTIONS preflight...');
        for (const allowedOrigin of [
          'https://main.d1234abcd.amplifyapp.com',
          'https://kohrasaathi.in',
          'https://portal.kohrasaathi.in',
          'https://base.kohrasaathi.in',
        ]) {
          const preflight = await fetch(`${baseUrl}/api/health`, {
            method: 'OPTIONS',
            headers: { Origin: allowedOrigin },
          });
          assert.equal(preflight.status, 204);
          assert.equal(preflight.headers.get('access-control-allow-origin'), allowedOrigin);
          assert.notEqual(preflight.headers.get('access-control-allow-origin'), '*');

          const getRes = await fetch(`${baseUrl}/api/health`, {
            headers: { Origin: allowedOrigin },
          });
          assert.equal(getRes.status, 200);
          assert.equal(getRes.headers.get('access-control-allow-origin'), allowedOrigin);
        }

        console.log('5. Testing CORS rejects unconfigured origins...');
        for (const blockedOrigin of ['https://evil.example.com', 'http://localhost:3000', 'null']) {
          const blockedPreflight = await fetch(`${baseUrl}/api/health`, {
            method: 'OPTIONS',
            headers: { Origin: blockedOrigin },
          });
          assert.equal(blockedPreflight.status, 403);
          assert.equal(blockedPreflight.headers.get('access-control-allow-origin'), null);

          const blockedGet = await fetch(`${baseUrl}/api/health`, {
            headers: { Origin: blockedOrigin },
          });
          assert.equal(blockedGet.status, 403);
          assert.equal(blockedGet.headers.get('access-control-allow-origin'), null);
        }

        // Verify /api/health honesty & zero secret leakage
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        const healthJson = await healthRes.json();
        const serialized = JSON.stringify(healthJson);
        assert.equal(healthJson.integrations.awsDynamoConfigured, false);
        assert.equal(healthJson.integrations.awsSnsConfigured, false);
        assert.notEqual(healthJson.authMode.mode, 'cognito');
        assert.ok(!serialized.includes('secret-gemini-key-should-not-leak'));
        assert.ok(!serialized.includes('re_secret_should_not_leak'));
        assert.ok(!serialized.includes('prod-session-secret'));
        assert.ok(!serialized.includes('prod-otp-secret'));
        assert.ok(!serialized.includes('noreply@kohrasaathi.in'));
      } finally {
        await new Promise((resolve) => srv.close(resolve));
      }
    },
  );

  // Also ensure wildcard '*' in ALLOWED_ORIGINS is ignored
  const parsedWithWildcard = parseAllowedOrigins({
    NODE_ENV: 'production',
    ALLOWED_ORIGINS: '*, https://app.kohrasaathi.in',
  });
  assert.equal(parsedWithWildcard.has('*'), false);
  assert.equal(parsedWithWildcard.has('https://app.kohrasaathi.in'), true);
  assert.equal(isOriginAllowed('https://unlisted.example.com', parsedWithWildcard, 'api.kohrasaathi.in', true), false);
}

async function testLocalhostDevelopmentBehavior() {
  console.log('6. Testing localhost development works without production secrets...');
  await withEnv(
    {
      NODE_ENV: 'development',
      SESSION_SECRET: undefined,
      OTP_HMAC_SECRET: undefined,
      ALLOWED_ORIGINS: undefined,
      APP_URL: undefined,
      APP_BASE_URL: undefined,
    },
    async () => {
      validateAuthSecrets();
      const app = await createKohraApp({ mountVite: false });
      const srv = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const baseUrl = `http://127.0.0.1:${srv.address().port}`;
      try {
        const localCors = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: 'http://localhost:3000' },
        });
        assert.equal(localCors.status, 200);
        assert.equal(localCors.headers.get('access-control-allow-origin'), 'http://localhost:3000');

        const blockedDevCors = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: 'https://unknown-origin.example.com' },
        });
        assert.equal(blockedDevCors.status, 403);
        assert.equal(blockedDevCors.headers.get('access-control-allow-origin'), null);
      } finally {
        await new Promise((resolve) => srv.close(resolve));
      }
    },
  );
}

async function testFrontendApiBaseUrl() {
  console.log('7. Testing frontend API base URL relative & absolute configurations...');
  assert.equal(buildApiUrl('/api/health', ''), '/api/health');
  assert.equal(buildApiUrl('/api/health', '   '), '/api/health');
  assert.equal(
    buildApiUrl('/api/health', 'https://abc123.execute-api.ap-south-1.amazonaws.com'),
    'https://abc123.execute-api.ap-south-1.amazonaws.com/api/health',
  );
  assert.equal(
    buildApiUrl('/api/health', 'https://abc123.execute-api.ap-south-1.amazonaws.com/'),
    'https://abc123.execute-api.ap-south-1.amazonaws.com/api/health',
  );
  assert.equal(
    buildApiUrl('/api/health', 'https://abc123.execute-api.ap-south-1.amazonaws.com/api'),
    'https://abc123.execute-api.ap-south-1.amazonaws.com/api/health',
  );
  assert.equal(
    buildApiUrl('/api/journeys/simulate', 'https://abc123.execute-api.ap-south-1.amazonaws.com/api/'),
    'https://abc123.execute-api.ap-south-1.amazonaws.com/api/journeys/simulate',
  );
  assert.equal(
    buildApiUrl('/api/journeys/simulate', 'https://abc123.execute-api.ap-south-1.amazonaws.com/prod'),
    'https://abc123.execute-api.ap-south-1.amazonaws.com/prod/api/journeys/simulate',
  );
  assert.equal(
    buildApiUrl('/api/journeys/simulate', 'https://abc123.execute-api.ap-south-1.amazonaws.com/prod/api/'),
    'https://abc123.execute-api.ap-south-1.amazonaws.com/prod/api/journeys/simulate',
  );

  // Verify Authorization header preservation via api wrapper
  const origFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedAuth = '';
  setAuthToken('phase6a-test-bearer-token');
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    const headers = new Headers(init?.headers);
    capturedAuth = headers.get('Authorization') || '';
    return new Response(JSON.stringify({ user: { id: 'u1' }, authMode: { mode: 'local_dev', label: 'test', region: 'local' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    await api.getProfile();
    assert.equal(capturedUrl, '/api/auth/me');
    assert.equal(capturedAuth, 'Bearer phase6a-test-bearer-token');
  } finally {
    setAuthToken(null);
    globalThis.fetch = origFetch;
  }
}

async function main() {
  await testProductionSecretsValidation();
  await testLocalhostDevelopmentBehavior();
  await testFrontendApiBaseUrl();
  console.log('All Phase 6A configuration hardening tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
