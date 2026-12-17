import assert from 'node:assert/strict';
import { db } from '../src/server/db.ts';
import { sampleRouteSegments } from '../src/server/integrations/routing.ts';
import { findClosestHourIndex, mapOpenMeteoItemToSegmentWeather } from '../src/server/integrations/weather.ts';
import { runPythonRiskEngine } from '../src/server/integrations/pythonEngine.ts';
import { buildGroundedAdvisorContext } from '../src/server/integrations/geminiAdvisor.ts';

async function runPhase2UnitTests() {
  console.log('1. Testing route segmentation & ETA calculation...');
  const coords = [
    [28.6139, 77.2090], // New Delhi
    [28.2000, 77.5000],
    [27.8000, 77.7500],
    [27.1767, 78.0081], // Agra
  ];
  const departureIso = '2026-12-17T00:30:00.000Z'; // 06:00 IST
  const segments = sampleRouteSegments(coords, 220, 180, departureIso, 'New Delhi, Delhi', 'Agra, Uttar Pradesh', 'Mathura');
  assert.ok(segments.length >= 3 && segments.length <= 9, `Expected 3..9 segments, got ${segments.length}`);
  assert.equal(segments[0].label, 'New Delhi');
  assert.equal(segments[segments.length - 1].label, 'Agra');
  assert.equal(segments[0].distanceFromStartKm, 0);
  assert.equal(segments[segments.length - 1].distanceFromStartKm, 220);
  assert.equal(segments[0].estimatedArrivalIso, '2026-12-17T00:30:00.000Z');
  assert.equal(segments[segments.length - 1].estimatedArrivalIso, '2026-12-17T03:30:00.000Z');

  assert.throws(() => {
    sampleRouteSegments(coords, 220, 180, 'not-a-timestamp', 'Delhi', 'Agra');
  }, /Invalid departure timestamp/);

  console.log('2. Testing weather mapping & unavailable weather preservation...');
  const mockItem = {
    latitude: 27.82,
    longitude: 77.77,
    elevation: 174,
    hourly: {
      time: ['2026-12-17T00:00', '2026-12-17T01:00', '2026-12-17T02:00', '2026-12-17T03:00'],
      visibility: [500, 110, 450, 4200],
      temperature_2m: [8.1, 7.2, 8.9, 13.5],
      dew_point_2m: [7.8, 7.0, 8.1, 9.2],
      relative_humidity_2m: [96, 98, 92, 74],
      wind_speed_10m: [4.0, 2.5, 5.2, 9.4],
      precipitation: [0, 0, 0, 0],
      cloud_cover: [80, 95, 70, 20],
      weather_code: [45, 45, 2, 1],
    },
  };
  const closestIdx = findClosestHourIndex(mockItem.hourly.time, segments[1].estimatedArrivalIso);
  assert.ok(closestIdx >= 0 && closestIdx < mockItem.hourly.time.length);

  const mappedSeg = mapOpenMeteoItemToSegmentWeather(segments[1], mockItem, new Date().toISOString());
  assert.equal(mappedSeg.dataAvailability, 'available');
  assert.equal(mappedSeg.dataType, 'forecast');
  assert.ok(mappedSeg.spatialGridDistanceKm !== null && mappedSeg.spatialGridDistanceKm >= 0);
  assert.ok(mappedSeg.weatherDescription && mappedSeg.weatherDescription !== 'Unavailable');

  const unavailableSeg = mapOpenMeteoItemToSegmentWeather(segments[0], null, new Date().toISOString());
  assert.equal(unavailableSeg.dataAvailability, 'unavailable');
  assert.equal(unavailableSeg.dataType, 'unavailable');
  assert.equal(unavailableSeg.visibilityM, null);
  assert.equal(unavailableSeg.temperatureC, null);
  assert.equal(unavailableSeg.weatherDescription, 'Unavailable');

  console.log('3. Testing Python risk engine + confidence decoupling & missing inputs...');
  const nowIso = new Date().toISOString();
  const assessment = await runPythonRiskEngine([
    {
      segment_index: 0,
      latitude: segments[0].latitude,
      longitude: segments[0].longitude,
      label: segments[0].label,
      travel_mode: 'car',
      estimated_arrival_iso: segments[0].estimatedArrivalIso,
      distance_from_start_km: segments[0].distanceFromStartKm,
      visibility_m: 8500,
      temperature_c: 14,
      dew_point_c: 9,
      humidity_pct: 68,
      wind_speed_kmh: 10,
      precipitation_mm: 0,
      cloud_cover_pct: 20,
      weather_code: 1,
      weather_description: 'Mainly clear',
      source_name: 'Open-Meteo Forecast API',
      data_type: 'forecast',
      data_availability: 'available',
      source_timestamp_iso: segments[0].estimatedArrivalIso,
      retrieved_timestamp_iso: nowIso,
      spatial_grid_distance_km: 2.1,
      reported_hazards: [],
    },
    {
      segment_index: 1,
      latitude: segments[1].latitude,
      longitude: segments[1].longitude,
      label: segments[1].label,
      travel_mode: 'car',
      estimated_arrival_iso: segments[1].estimatedArrivalIso,
      distance_from_start_km: segments[1].distanceFromStartKm,
      visibility_m: 110,
      temperature_c: 7.2,
      dew_point_c: 7.0,
      humidity_pct: 98,
      wind_speed_kmh: 2.5,
      precipitation_mm: 0,
      cloud_cover_pct: 95,
      weather_code: 45,
      weather_description: 'Fog',
      source_name: 'Open-Meteo Forecast API',
      data_type: 'forecast',
      data_availability: 'available',
      source_timestamp_iso: segments[1].estimatedArrivalIso,
      retrieved_timestamp_iso: nowIso,
      spatial_grid_distance_km: 2.5,
      reported_hazards: [],
    },
  ]);

  assert.equal(assessment.assessment_status, 'complete');
  assert.equal(assessment.highest_risk_segment_index, 1);
  assert.ok(assessment.highest_risk_segment_summary);
  assert.equal(assessment.highest_risk_segment_summary.segment_index, 1);
  assert.equal(assessment.highest_risk_segment_summary.weather_description, 'Fog');
  assert.ok(Array.isArray(assessment.confidence_reasons) && assessment.confidence_reasons.length > 0);
  for (const fac of Object.values(assessment.segments[1].factors)) {
    assert.ok(fac.explanation, 'Factor missing explanation');
    assert.ok(fac.source, 'Factor missing source');
  }

  console.log('4. Testing incomplete assessment when visibility is missing...');
  const incompleteAssessment = await runPythonRiskEngine([
    {
      segment_index: 0,
      latitude: 28.6139,
      longitude: 77.209,
      label: 'Delhi',
      travel_mode: 'car',
      estimated_arrival_iso: departureIso,
      distance_from_start_km: 0,
      visibility_m: null,
      temperature_c: null,
      dew_point_c: null,
      humidity_pct: null,
      wind_speed_kmh: null,
      precipitation_mm: null,
      cloud_cover_pct: null,
      weather_code: null,
      weather_description: 'Unavailable',
      source_name: 'Open-Meteo Forecast API',
      data_type: 'unavailable',
      data_availability: 'unavailable',
      source_timestamp_iso: null,
      retrieved_timestamp_iso: nowIso,
      spatial_grid_distance_km: null,
      reported_hazards: [],
    },
  ]);
  assert.equal(incompleteAssessment.assessment_status, 'incomplete');
  assert.equal(incompleteAssessment.risk_score, null);
  assert.equal(incompleteAssessment.risk_category, 'Incomplete');

  console.log('5. Testing Gemini advisor grounded context builder...');
  const grounded = buildGroundedAdvisorContext({
    journeyTitle: 'Delhi to Agra',
    travelMode: 'car',
    departureIso,
    distanceKm: 220,
    durationMin: 180,
    assessment,
  });
  assert.equal(grounded.assessmentSummary.risk_score, assessment.risk_score);
  assert.equal(grounded.assessmentSummary.confidence_score, assessment.confidence_score);
  assert.deepEqual(grounded.assessmentSummary.confidence_reasons, assessment.confidence_reasons);
  assert.equal(grounded.assessmentSummary.highest_risk_segment_summary.segment_index, 1);
  assert.equal(grounded.segments[1].weather_description, 'Fog');

  console.log('Phase 2 unit & engine tests passed!');
}

async function runLiveHttpTests() {
  const { createKohraApp } = await import('../../server.ts');
  const sentOtps = new Map();
  const mockEmailProvider = {
    name: 'mock-test',
    isConfigured: () => true,
    async sendVerificationOtp({ to, code }) {
      sentOtps.set(to.toLowerCase(), code);
      return { messageId: `mock_${Date.now()}`, provider: 'mock-test' };
    },
    async sendPasswordResetOtp({ to, code }) {
      sentOtps.set(`reset:${to.toLowerCase()}`, code);
      return { messageId: `mock_${Date.now()}`, provider: 'mock-test' };
    },
  };

  const app = await createKohraApp({ emailProvider: mockEmailProvider, mountVite: false });
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  console.log(`6. Running live HTTP tests against ephemeral test server ${baseUrl}...`);

  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const emailA = `alpha_${suffix}@example.com`;
  const emailB = `beta_${suffix}@example.com`;

  try {
    // A. Invalid coordinates & invalid timestamps return 400
    const badCoordResp = await fetch(`${baseUrl}/api/journeys/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originLat: 28.6,
        originLon: 77.2,
        destLat: 'not-a-num',
        destLon: 78.0,
        departureIso: '2026-12-17T01:00:00Z',
      }),
    });
    assert.equal(badCoordResp.status, 400);

    const badTimeResp = await fetch(`${baseUrl}/api/journeys/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originLat: 28.6139,
        originLon: 77.209,
        destLat: 27.1767,
        destLon: 78.0081,
        departureIso: 'invalid-date-string',
      }),
    });
    assert.equal(badTimeResp.status, 400);

    // B. Real preview route (Delhi -> Agra)
    const previewResp = await fetch(`${baseUrl}/api/journeys/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originLat: 28.6139,
        originLon: 77.209,
        originLabel: 'New Delhi, Delhi',
        destLat: 27.1767,
        destLon: 78.0081,
        destinationLabel: 'Agra, Uttar Pradesh',
        travelMode: 'car',
        departureIso: new Date(Date.now() + 3600 * 1000).toISOString(),
      }),
    });
    assert.equal(previewResp.status, 200);
    const previewJson = await previewResp.json();
    assert.ok(previewJson.route?.segments?.length >= 3);
    assert.equal(typeof previewJson.route?.isFallback, 'boolean');
    assert.ok(previewJson.assessment?.highest_risk_segment_summary);
    assert.ok(Array.isArray(previewJson.assessment?.confidence_reasons));
    console.log(`   Preview OK: provider=${previewJson.route.provider}, isFallback=${previewJson.route.isFallback}, segments=${previewJson.assessment.segments.length}, risk=${previewJson.assessment.risk_score}/100`);

    // C. User isolation check using captured OTP (never devVerificationCode in HTTP response)
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'User Alpha',
        email: emailA,
        password: 'WinterFog!2026',
        confirmPassword: 'WinterFog!2026',
        privacyConsent: true,
      }),
    });
    assert.equal(regA.status, 201);
    const regAJson = await regA.json();
    assert.equal(regAJson.devVerificationCode, undefined);

    const verA = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: emailA, code: sentOtps.get(emailA) }),
    });
    assert.equal(verA.status, 200);
    const tokenA = (await verA.json()).token;

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'User Beta',
        email: emailB,
        password: 'WinterFog!2026',
        confirmPassword: 'WinterFog!2026',
        privacyConsent: true,
      }),
    });
    assert.equal(regB.status, 201);
    const verB = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: emailB, code: sentOtps.get(emailB) }),
    });
    assert.equal(verB.status, 200);
    const tokenB = (await verB.json()).token;

    const saveResp = await fetch(`${baseUrl}/api/journeys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        title: 'Isolation Test Journey',
        originLat: 28.6139,
        originLon: 77.209,
        originLabel: 'New Delhi, Delhi',
        destLat: 27.1767,
        destLon: 78.0081,
        destinationLabel: 'Agra, Uttar Pradesh',
        travelMode: 'car',
        departureIso: new Date(Date.now() + 3600 * 1000).toISOString(),
      }),
    });
    assert.equal(saveResp.status, 201);
    const savedJourney = (await saveResp.json()).journey;

    const getByB = await fetch(`${baseUrl}/api/journeys/${savedJourney.id}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(getByB.status, 404);

    const timelineByB = await fetch(`${baseUrl}/api/journeys/${savedJourney.id}/timeline`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(timelineByB.status, 404);

    // D. Live Gemini advisor grounded test
    const advisorResp = await fetch(`${baseUrl}/api/advisor/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        journeyTitle: 'New Delhi to Agra',
        travelMode: 'car',
        departureIso: savedJourney.departureIso,
        distanceKm: previewJson.route.distanceKm,
        durationMin: previewJson.route.durationMin,
        assessment: previewJson.assessment,
      }),
    });
    assert.equal(advisorResp.status, 200);
    const advisorJson = await advisorResp.json();
    assert.ok(advisorJson.answer && advisorJson.answer.length > 40);
    console.log(`   Gemini Advisor OK (${advisorJson.model}, ${advisorJson.answer.length} chars)`);

    const delResp = await fetch(`${baseUrl}/api/journeys/${savedJourney.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(delResp.status, 200);

    console.log('All Phase 2 live HTTP tests passed!');
  } finally {
    db.prepare('DELETE FROM users WHERE email IN (?, ?)').run(emailA, emailB);
    await new Promise((resolve) => server.close(resolve));
  }
}

runPhase2UnitTests()
  .then(() => {
    if (process.env.TEST_LIVE === '1') {
      return runLiveHttpTests();
    }
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
