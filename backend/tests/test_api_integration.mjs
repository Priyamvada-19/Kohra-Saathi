import assert from 'node:assert/strict';
import { runPythonRiskEngine } from '../src/server/integrations/pythonEngine.ts';
import { describeWmoCode } from '../src/server/integrations/weather.ts';
import { hashPassword, signSessionToken, verifyPassword, verifySessionToken } from '../src/server/auth.ts';

async function runTests() {
  console.log('1. Testing password hashing & timing-safe verification...');
  const hash = await hashPassword('WinterFog2026');
  assert.equal(await verifyPassword('WinterFog2026', hash), true);
  assert.equal(await verifyPassword('WrongPass123', hash), false);

  console.log('2. Testing HMAC session token signing & verification...');
  const mockUser = { id: 'user-123', email: 'test@example.com' };
  const token = signSessionToken(mockUser);
  const claims = verifySessionToken(token);
  assert.equal(claims?.sub, 'user-123');
  assert.equal(verifySessionToken(token + 'tampered'), null);

  console.log('3. Testing Node-to-Python Risk Engine bridge...');
  const nowIso = new Date().toISOString();
  const assessment = await runPythonRiskEngine([
    {
      segment_index: 0,
      latitude: 28.6139,
      longitude: 77.209,
      label: 'Delhi NCR',
      travel_mode: 'car',
      estimated_arrival_iso: '2026-12-17T01:00:00Z',
      distance_from_start_km: 0,
      visibility_m: 120,
      temperature_c: 7.5,
      dew_point_c: 7.1,
      humidity_pct: 96,
      wind_speed_kmh: 3.2,
      precipitation_mm: 0,
      cloud_cover_pct: 90,
      weather_code: 45,
      source_name: 'Open-Meteo Forecast API',
      data_type: 'forecast',
      data_availability: 'available',
      source_timestamp_iso: '2026-12-17T01:00:00Z',
      retrieved_timestamp_iso: nowIso,
      spatial_grid_distance_km: 5.0,
      reported_hazards: [],
    },
  ]);
  assert.equal(assessment.assessment_status, 'complete');
  assert.ok(assessment.risk_score >= 45, `Expected elevated fog risk, got ${assessment.risk_score}`);
  assert.equal(describeWmoCode(45), 'Fog');

  console.log('All Node + Python integration tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
