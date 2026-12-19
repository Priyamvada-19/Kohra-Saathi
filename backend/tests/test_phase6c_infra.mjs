import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GetParametersCommand } from '@aws-sdk/client-ssm';
import { resetDataStoreForTests, setDataStoreForTests } from '../src/server/db.ts';
import { loadSsmSecretsIfConfigured } from '../src/server/secrets.ts';
import { runScheduledMonitoringCycle } from '../src/server/monitoring.ts';
import { runPhase6cValidation } from '../../infrastructure/validate.mjs';

const ROOT_DIR = path.resolve(import.meta.dirname, '../..');

function makeJourney(overrides = {}) {
  return {
    id: overrides.id || 'j-1',
    user_id: overrides.user_id || 'u-1',
    title: overrides.title || 'Delhi to Agra',
    origin_label: 'Delhi',
    origin_lat: 28.6139,
    origin_lon: 77.209,
    destination_label: 'Agra',
    destination_lat: 27.1767,
    destination_lon: 78.0081,
    travel_mode: 'car',
    departure_iso: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
    distance_km: 210,
    duration_min: 200,
    route_geometry_json: '[]',
    route_provider: 'osrm',
    monitoring_enabled: 1,
    monitor_interval_min: 60,
    last_risk_score: 40,
    last_risk_category: 'Moderate',
    last_confidence_score: 80,
    // Empty segments array causes runMonitorCheckForJourney to return null without external HTTP calls
    last_assessment_json: JSON.stringify({ segments: [] }),
    last_checked_at: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

async function testSsmSecretLoader() {
  // 1. Local dev mode: no SSM_*_PARAM set -> 0 calls
  let calls = 0;
  const noopClient = {
    async send() {
      calls++;
      return {};
    },
  };
  const emptyRes = await loadSsmSecretsIfConfigured({ NODE_ENV: 'development' }, noopClient);
  assert.deepEqual(emptyRes.loadedKeys, []);
  assert.equal(calls, 0);

  // 2. Loads configured SSM SecureString parameters into env without logging secrets
  const env = {
    NODE_ENV: 'production',
    AWS_REGION: 'ap-south-1',
    SSM_SESSION_SECRET_PARAM: '/kohra-saathi/prod/SESSION_SECRET',
    SSM_OTP_HMAC_SECRET_PARAM: '/kohra-saathi/prod/OTP_HMAC_SECRET',
    SSM_RESEND_API_KEY_PARAM: '/kohra-saathi/prod/RESEND_API_KEY',
    SSM_GEMINI_API_KEY_PARAM: '/kohra-saathi/prod/GEMINI_API_KEY',
  };

  let capturedWithDecryption = false;
  let capturedNames = [];
  const mockClient = {
    async send(cmd) {
      assert.ok(cmd instanceof GetParametersCommand);
      capturedWithDecryption = Boolean(cmd.input.WithDecryption);
      capturedNames = cmd.input.Names || [];
      return {
        Parameters: [
          { Name: '/kohra-saathi/prod/SESSION_SECRET', Value: 'super_session_secret_value_123' },
          { Name: '/kohra-saathi/prod/OTP_HMAC_SECRET', Value: 'super_otp_hmac_secret_value_123' },
          { Name: '/kohra-saathi/prod/RESEND_API_KEY', Value: 're_mock_test_key_value_123' },
          { Name: '/kohra-saathi/prod/GEMINI_API_KEY', Value: 'gemini_mock_key_value_123' },
        ],
        InvalidParameters: [],
      };
    },
  };

  const originalLog = console.log;
  const logs = [];
  console.log = (...args) => logs.push(args.map(String).join(' '));
  try {
    const loaded = await loadSsmSecretsIfConfigured(env, mockClient);
    assert.equal(capturedWithDecryption, true);
    assert.equal(capturedNames.length, 4);
    assert.deepEqual(loaded.loadedKeys.sort(), [
      'GEMINI_API_KEY',
      'OTP_HMAC_SECRET',
      'RESEND_API_KEY',
      'SESSION_SECRET',
    ]);
    assert.equal(env.SESSION_SECRET, 'super_session_secret_value_123');
    assert.equal(env.OTP_HMAC_SECRET, 'super_otp_hmac_secret_value_123');
    assert.equal(env.RESEND_API_KEY, 're_mock_test_key_value_123');
    assert.equal(env.GEMINI_API_KEY, 'gemini_mock_key_value_123');
    assert.ok(!logs.join('\n').includes('super_session_secret_value_123'));
  } finally {
    console.log = originalLog;
  }

  // 3. Rejects missing/invalid SSM parameter
  await assert.rejects(
    () =>
      loadSsmSecretsIfConfigured(
        {
          SSM_SESSION_SECRET_PARAM: '/kohra-saathi/prod/MISSING',
        },
        {
          async send() {
            return { InvalidParameters: ['/kohra-saathi/prod/MISSING'], Parameters: [] };
          },
        },
      ),
    /Unable to load required SSM Parameter Store parameter/,
  );

  // 4. Rejects empty parameter value
  await assert.rejects(
    () =>
      loadSsmSecretsIfConfigured(
        {
          SSM_SESSION_SECRET_PARAM: '/kohra-saathi/prod/EMPTY',
        },
        {
          async send() {
            return { InvalidParameters: [], Parameters: [{ Name: '/kohra-saathi/prod/EMPTY', Value: '   ' }] };
          },
        },
      ),
    /empty value/,
  );

  console.log('  [PASS] loadSsmSecretsIfConfigured() behavior and safety verified.');
}

async function testScheduledMonitoringCycle() {
  const recentCheckedIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const dueCheckedIso = new Date(Date.now() - 90 * 60 * 1000).toISOString();

  const mockJourneys = [
    makeJourney({ id: 'j-recent', monitor_interval_min: 60, last_checked_at: recentCheckedIso }),
    makeJourney({ id: 'j-due', monitor_interval_min: 60, last_checked_at: dueCheckedIso }),
    makeJourney({
      id: 'j-corrupt',
      monitor_interval_min: 60,
      last_checked_at: null,
      last_assessment_json: '{broken-json',
    }),
  ];

  const fakeStore = {
    kind: 'dynamodb',
    journeys: {
      async listActiveMonitored() {
        return mockJourneys;
      },
    },
    users: {
      async findById(uid) {
        return { id: uid };
      },
    },
  };

  setDataStoreForTests(fakeStore);
  const origErr = console.error;
  console.error = () => {};
  try {
    const summary = await runScheduledMonitoringCycle();
    assert.equal(summary.totalMonitored, 3);
    assert.equal(summary.skippedInterval, 1);
    assert.equal(summary.evaluated, 1);
    assert.equal(summary.errors, 1);

    const forced = await runScheduledMonitoringCycle({ ignoreInterval: true });
    assert.equal(forced.skippedInterval, 0);
    assert.equal(forced.evaluated, 2);
    assert.equal(forced.errors, 1);
  } finally {
    console.error = origErr;
    resetDataStoreForTests();
  }

  console.log('  [PASS] runScheduledMonitoringCycle() interval filtering and error isolation verified.');
}

async function testMonitorHandlerFileExists() {
  const handlerPath = path.join(ROOT_DIR, 'backend', 'src', 'handlers', 'monitorLambda.ts');
  assert.ok(fs.existsSync(handlerPath), 'Missing monitorLambda.ts');
  const content = fs.readFileSync(handlerPath, 'utf8');
  assert.ok(content.includes('/_internal/monitor'));
  assert.ok(content.includes('/api/health'));
  assert.ok(content.includes('runScheduledMonitoringCycle'));
  assert.ok(content.includes('loadSsmSecretsIfConfigured'));
  console.log('  [PASS] monitorLambda.ts handler contract verified.');
}

async function main() {
  console.log('Running Phase 6C AWS Infrastructure & Runtime Enablement tests...\n');
  await testSsmSecretLoader();
  await testScheduledMonitoringCycle();
  await testMonitorHandlerFileExists();
  await runPhase6cValidation({ verbose: true });
  console.log('\nAll Phase 6C infrastructure and runtime enablement tests PASSED.');
}

main().catch((err) => {
  console.error('Phase 6C test FAILED:', err);
  process.exit(1);
});
