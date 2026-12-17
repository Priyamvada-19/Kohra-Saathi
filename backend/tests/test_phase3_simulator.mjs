import assert from 'node:assert/strict';
import { db } from '../src/server/db.ts';
import { sampleRouteSegments } from '../src/server/integrations/routing.ts';
import { mapOpenMeteoItemToSegmentWeather } from '../src/server/integrations/weather.ts';
import { evaluateDepartureComparisons } from '../src/server/integrations/departureComparison.ts';
import { buildGroundedAdvisorContext } from '../src/server/integrations/geminiAdvisor.ts';

function makeWindow({
  windowId,
  windowLabel,
  isOriginal,
  departureIso,
  riskScore,
  riskCategory,
  confidenceScore = 82,
  assessmentStatus = 'complete',
  dataAvailabilityStatus = 'Complete',
  incompleteSegmentCount = 0,
  totalSegmentCount = 4,
  lowestVisibilityM = 450,
  peakRiskScore = riskScore,
  peakVisibilityM = lowestVisibilityM,
  segments = null,
}) {
  const defaultSegments =
    segments ||
    [0, 1, 2, 3].map((idx) => {
      const isPeak = idx === 1;
      const segRisk = riskScore === null ? null : isPeak ? peakRiskScore : Math.max(0, riskScore - 6);
      const segVis = lowestVisibilityM === null ? null : isPeak ? peakVisibilityM : lowestVisibilityM + 800;
      const segStatus = idx < incompleteSegmentCount || assessmentStatus === 'incomplete' ? 'incomplete' : 'complete';
      return {
        segmentIndex: idx,
        label: ['Origin', 'Midway Highway', 'Bypass', 'Destination'][idx],
        latitude: 28.6 - idx * 0.4,
        longitude: 77.2 + idx * 0.25,
        distanceFromStartKm: idx * 70,
        estimatedArrivalIso: new Date(new Date(departureIso).getTime() + idx * 60 * 60 * 1000).toISOString(),
        riskScore: segStatus === 'incomplete' ? null : segRisk,
        riskCategory: segStatus === 'incomplete' ? 'Incomplete' : riskCategory,
        confidenceScore,
        forecastVisibilityM: segStatus === 'incomplete' ? null : segVis,
        weatherDescription: segStatus === 'incomplete' ? 'Unavailable' : isPeak && (segVis ?? 9999) < 400 ? 'Fog' : 'Mainly clear',
        dataAvailability: segStatus === 'incomplete' ? 'Unavailable' : 'Complete',
        assessmentStatus: segStatus,
      };
    });

  const highestRiskSegment =
    assessmentStatus === 'incomplete' && riskScore === null
      ? null
      : {
          segmentIndex: 1,
          label: 'Midway Highway',
          distanceFromStartKm: 70,
          estimatedArrivalIso: defaultSegments[1].estimatedArrivalIso,
          riskScore: peakRiskScore,
          riskCategory,
          confidenceScore,
          forecastVisibilityM: peakVisibilityM,
          weatherDescription: (peakVisibilityM ?? 9999) < 400 ? 'Fog' : 'Mainly clear',
        };

  return {
    windowId,
    windowLabel,
    isOriginal,
    departureIso,
    estimatedArrivalIso: new Date(new Date(departureIso).getTime() + 180 * 60 * 1000).toISOString(),
    estimatedDurationMin: 180,
    fogDelayNote: 'Test window',
    assessmentStatus,
    dataAvailabilityStatus,
    riskScore,
    riskCategory,
    confidenceScore,
    confidenceReasons: [],
    dataStatus: dataAvailabilityStatus === 'Unavailable' ? 'Forecast unavailable' : 'Open-Meteo Hourly Forecast',
    summaryFactors: { visibility: riskScore },
    highestRiskSegment,
    lowestVisibilityM,
    incompleteSegmentCount,
    totalSegmentCount,
    segments: defaultSegments,
  };
}

async function runPhase3UnitTests() {
  console.log('1. Testing IST midnight rollover & segment ETA shifting across departure windows...');
  const coords = [
    [28.6139, 77.209],
    [28.15, 77.52],
    [27.65, 77.78],
    [27.1767, 78.0081],
  ];
  const origIso = new Date('2026-12-16T22:30:00+05:30').toISOString();
  const alt2hIso = new Date(new Date(origIso).getTime() + 2 * 3600 * 1000).toISOString();
  const alt4hIso = new Date(new Date(origIso).getTime() + 4 * 3600 * 1000).toISOString();

  const segsOrig = sampleRouteSegments(coords, 210, 180, origIso, 'New Delhi', 'Agra');
  const segsAlt2 = sampleRouteSegments(coords, 210, 180, alt2hIso, 'New Delhi', 'Agra');
  const segsAlt4 = sampleRouteSegments(coords, 210, 180, alt4hIso, 'New Delhi', 'Agra');

  assert.equal(segsOrig[0].estimatedArrivalIso, origIso);
  assert.equal(segsAlt2[0].estimatedArrivalIso, alt2hIso);
  assert.equal(segsAlt4[segsAlt4.length - 1].estimatedArrivalIso, new Date(new Date(alt4hIso).getTime() + 180 * 60 * 1000).toISOString());

  console.log('2. Testing distinct hourly forecast extraction & missing horizon detection...');
  const mockOpenMeteo = {
    latitude: 28.15,
    longitude: 77.52,
    hourly: {
      time: [
        '2026-12-16T17:00',
        '2026-12-16T18:00',
        '2026-12-16T19:00',
        '2026-12-16T20:00',
        '2026-12-16T21:00',
        '2026-12-16T22:00',
      ],
      visibility: [180, 260, 420, 1500, 4200, 7800],
      temperature_2m: [7.5, 7.2, 7.8, 9.5, 11.2, 13.0],
      dew_point_2m: [7.3, 7.0, 7.2, 8.1, 8.8, 9.4],
      relative_humidity_2m: [98, 97, 94, 88, 82, 76],
      wind_speed_10m: [2.0, 2.5, 3.8, 6.0, 8.5, 10.2],
      precipitation: [0, 0, 0, 0, 0, 0],
      cloud_cover: [95, 92, 80, 50, 30, 15],
      weather_code: [45, 45, 45, 2, 1, 0],
    },
  };
  const nowIso = new Date().toISOString();
  const mappedOrig = mapOpenMeteoItemToSegmentWeather(segsOrig[1], mockOpenMeteo, nowIso);
  const mappedAlt2 = mapOpenMeteoItemToSegmentWeather(segsAlt2[1], mockOpenMeteo, nowIso);
  const mappedAlt4 = mapOpenMeteoItemToSegmentWeather(segsAlt4[1], mockOpenMeteo, nowIso);

  assert.equal(mappedOrig.dataType, 'forecast');
  assert.equal(mappedAlt2.dataType, 'forecast');
  assert.equal(mappedAlt4.dataType, 'forecast');
  assert.ok(
    mappedOrig.visibilityM !== mappedAlt2.visibilityM && mappedAlt2.visibilityM !== mappedAlt4.visibilityM,
    'Different departure times must resolve different hourly forecast visibilities',
  );
  assert.ok((mappedAlt4.visibilityM ?? 0) > (mappedOrig.visibilityM ?? 99999));

  const outOfRangeIso = new Date('2026-12-26T06:00:00+05:30').toISOString();
  const outOfRangeSegs = sampleRouteSegments(coords, 210, 180, outOfRangeIso, 'New Delhi', 'Agra');
  const mappedOut = mapOpenMeteoItemToSegmentWeather(outOfRangeSegs[1], mockOpenMeteo, nowIso);
  assert.equal(mappedOut.dataType, 'unavailable');
  assert.equal(mappedOut.dataAvailability, 'unavailable');
  assert.equal(mappedOut.visibilityM, null);
  assert.equal(mappedOut.weatherDescription, 'Unavailable');

  console.log('3. Testing deterministic comparison engine: lower_risk & higher_risk...');
  const lowerRes = evaluateDepartureComparisons([
    makeWindow({
      windowId: 'original',
      windowLabel: 'Original (06:00 IST)',
      isOriginal: true,
      departureIso: origIso,
      riskScore: 68,
      riskCategory: 'High',
      peakRiskScore: 76,
      lowestVisibilityM: 120,
      peakVisibilityM: 120,
    }),
    makeWindow({
      windowId: 'alt_1',
      windowLabel: 'Alternative 1 (+2h)',
      isOriginal: false,
      departureIso: alt2hIso,
      riskScore: 41,
      riskCategory: 'Moderate',
      peakRiskScore: 48,
      lowestVisibilityM: 1200,
      peakVisibilityM: 1200,
    }),
    makeWindow({
      windowId: 'alt_2',
      windowLabel: 'Alternative 2 (+4h)',
      isOriginal: false,
      departureIso: alt4hIso,
      riskScore: 79,
      riskCategory: 'Very High',
      peakRiskScore: 86,
      lowestVisibilityM: 80,
      peakVisibilityM: 80,
    }),
  ]);
  assert.equal(lowerRes.comparisons[0].comparisonToOriginal.verdict, 'baseline');
  assert.equal(lowerRes.comparisons[1].comparisonToOriginal.verdict, 'lower_risk');
  assert.equal(lowerRes.comparisons[2].comparisonToOriginal.verdict, 'higher_risk');
  assert.equal(lowerRes.recommendation.status, 'alternative_lower_risk');
  assert.equal(lowerRes.recommendation.recommendedWindowId, 'alt_1');
  assert.equal(lowerRes.segmentComparisons.length, 4);
  assert.equal(lowerRes.segmentComparisons[1].byWindow.alt_1.visibilityDeltaFromOriginalM, 1080);

  console.log('4. Testing peak-bottleneck trade-off safety guard...');
  const tradeoffRes = evaluateDepartureComparisons([
    makeWindow({
      windowId: 'original',
      windowLabel: 'Original',
      isOriginal: true,
      departureIso: origIso,
      riskScore: 52,
      riskCategory: 'High',
      peakRiskScore: 60,
    }),
    makeWindow({
      windowId: 'alt_1',
      windowLabel: 'Alternative 1 (+2h)',
      isOriginal: false,
      departureIso: alt2hIso,
      riskScore: 44,
      riskCategory: 'Moderate',
      peakRiskScore: 70,
    }),
  ]);
  assert.equal(tradeoffRes.comparisons[1].comparisonToOriginal.verdict, 'similar_risk');
  assert.notEqual(tradeoffRes.recommendation.status, 'alternative_lower_risk');

  console.log('5. Testing equal/similar risk comparisons...');
  const equalRes = evaluateDepartureComparisons([
    makeWindow({
      windowId: 'original',
      windowLabel: 'Original',
      isOriginal: true,
      departureIso: origIso,
      riskScore: 48,
      riskCategory: 'High',
      peakRiskScore: 54,
    }),
    makeWindow({
      windowId: 'alt_1',
      windowLabel: 'Alternative 1 (+2h)',
      isOriginal: false,
      departureIso: alt2hIso,
      riskScore: 46.5,
      riskCategory: 'High',
      peakRiskScore: 53,
    }),
  ]);
  assert.equal(equalRes.comparisons[1].comparisonToOriginal.verdict, 'similar_risk');
  assert.equal(equalRes.recommendation.status, 'similar_across_windows');

  console.log('6. Testing confidence-aware gating & incomplete/missing forecast data...');
  const lowConfRes = evaluateDepartureComparisons([
    makeWindow({
      windowId: 'original',
      windowLabel: 'Original',
      isOriginal: true,
      departureIso: origIso,
      riskScore: 64,
      riskCategory: 'High',
      confidenceScore: 84,
    }),
    makeWindow({
      windowId: 'alt_1',
      windowLabel: 'Alternative 1 (Low Confidence)',
      isOriginal: false,
      departureIso: alt2hIso,
      riskScore: 18,
      riskCategory: 'Low',
      confidenceScore: 32,
    }),
    makeWindow({
      windowId: 'alt_2',
      windowLabel: 'Alternative 2 (Unavailable)',
      isOriginal: false,
      departureIso: alt4hIso,
      riskScore: null,
      riskCategory: 'Incomplete',
      confidenceScore: 15,
      assessmentStatus: 'incomplete',
      dataAvailabilityStatus: 'Unavailable',
      incompleteSegmentCount: 4,
      lowestVisibilityM: null,
      peakRiskScore: null,
      peakVisibilityM: null,
    }),
  ]);
  assert.equal(lowConfRes.comparisons[1].comparisonToOriginal.verdict, 'not_comparable');
  assert.equal(lowConfRes.comparisons[2].comparisonToOriginal.verdict, 'not_comparable');
  assert.equal(lowConfRes.recommendation.status, 'insufficient_data');

  console.log('7. Testing Gemini grounded simulation context builder...');
  const grounded = buildGroundedAdvisorContext({
    journeyTitle: 'New Delhi to Agra',
    travelMode: 'car',
    departureIso: origIso,
    distanceKm: 210,
    durationMin: 180,
    assessment: {
      assessment_status: 'complete',
      risk_score: 68,
      risk_category: 'High',
      confidence_score: 82,
      segments: [],
    },
    simulation: lowerRes,
  });
  assert.ok(grounded.departureSimulation);
  assert.equal(grounded.departureSimulation.recommendation.recommendedWindowId, 'alt_1');
  assert.equal(grounded.departureSimulation.windows.length, 3);
  assert.equal(grounded.departureSimulation.segmentComparisons.length, 4);

  console.log('Phase 3 simulation unit & comparison tests passed!');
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
  console.log(`8. Running live Phase 3 HTTP tests against ephemeral test server ${baseUrl}...`);

  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const testerEmail = `sim_tester_${suffix}@example.com`;

  try {
    // A. Invalid departure timestamp -> HTTP 400
    const badSimResp = await fetch(`${baseUrl}/api/journeys/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        originLat: 28.6139,
        originLon: 77.209,
        originLabel: 'New Delhi',
        destLat: 27.1767,
        destLon: 78.0081,
        destinationLabel: 'Agra',
        travelMode: 'car',
        departureWindows: [
          { id: 'original', isOriginal: true, label: 'Original', departureIso: new Date(Date.now() + 3600000).toISOString() },
          { id: 'alt_1', isOriginal: false, label: 'Bad Alt', departureIso: 'not-a-valid-date' },
        ],
      }),
    });
    assert.equal(badSimResp.status, 400);

    // B. Real 3-window simulation
    const baseDepMs = Date.now() + 2 * 3600 * 1000;
    const simResp = await fetch(`${baseUrl}/api/journeys/simulate`, {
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
        departureWindows: [
          { id: 'original', isOriginal: true, label: 'Original', departureIso: new Date(baseDepMs).toISOString() },
          { id: 'alt_1', isOriginal: false, label: 'Alternative 1 (+2h)', departureIso: new Date(baseDepMs + 2 * 3600000).toISOString() },
          { id: 'alt_2', isOriginal: false, label: 'Alternative 2 (+4h)', departureIso: new Date(baseDepMs + 4 * 3600000).toISOString() },
        ],
      }),
    });
    assert.equal(simResp.status, 200);
    const simJson = await simResp.json();
    assert.equal(simJson.comparisons.length, 3);
    assert.ok(simJson.recommendation?.headline);
    assert.ok(Array.isArray(simJson.segmentComparisons) && simJson.segmentComparisons.length >= 3);
    assert.equal(simJson.comparisons[0].comparisonToOriginal.verdict, 'baseline');
    assert.notEqual(
      simJson.comparisons[0].segments[1].estimatedArrivalIso,
      simJson.comparisons[1].segments[1].estimatedArrivalIso,
    );
    console.log(
      `   Live 3-window simulation OK: orig=${simJson.comparisons[0].riskScore}/100, alt1=${simJson.comparisons[1].riskScore}/100 (${simJson.comparisons[1].comparisonToOriginal.verdict}), alt2=${simJson.comparisons[2].riskScore}/100 (${simJson.comparisons[2].comparisonToOriginal.verdict})`,
    );

    // C. Out-of-forecast-coverage date (+14 days out)
    const farDepMs = Date.now() + 14 * 24 * 3600 * 1000;
    const farResp = await fetch(`${baseUrl}/api/journeys/simulate`, {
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
        departureWindows: [
          { id: 'original', isOriginal: true, label: 'Original', departureIso: new Date(baseDepMs).toISOString() },
          { id: 'alt_1', isOriginal: false, label: 'Far Future (+14d)', departureIso: new Date(farDepMs).toISOString() },
        ],
      }),
    });
    assert.equal(farResp.status, 200);
    const farJson = await farResp.json();
    assert.equal(farJson.comparisons[1].dataAvailabilityStatus, 'Unavailable');
    assert.equal(farJson.comparisons[1].riskScore, null);
    assert.equal(farJson.comparisons[1].comparisonToOriginal.verdict, 'not_comparable');
    console.log('   Out-of-coverage horizon check OK: returned Unavailable & not_comparable');

    // D. Authenticated Gemini advisor simulation explanation test
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Sim Advisor Tester',
        email: testerEmail,
        password: 'WinterFog!2026',
        confirmPassword: 'WinterFog!2026',
        privacyConsent: true,
      }),
    });
    assert.equal(reg.status, 201);
    const regJson = await reg.json();
    assert.equal(regJson.devVerificationCode, undefined);

    const ver = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testerEmail, code: sentOtps.get(testerEmail) }),
    });
    assert.equal(ver.status, 200);
    const token = (await ver.json()).token;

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
        departureIso: new Date(baseDepMs).toISOString(),
      }),
    });
    const previewJson = await previewResp.json();

    const advResp = await fetch(`${baseUrl}/api/advisor/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        journeyTitle: 'New Delhi to Agra',
        travelMode: 'car',
        departureIso: new Date(baseDepMs).toISOString(),
        distanceKm: previewJson.route.distanceKm,
        durationMin: previewJson.route.durationMin,
        assessment: previewJson.assessment,
        simulation: simJson,
      }),
    });
    assert.equal(advResp.status, 200);
    const advJson = await advResp.json();
    assert.ok(advJson.answer && advJson.answer.length > 50);
    console.log(`   Live Gemini simulation advisor OK (${advJson.model}, ${advJson.answer.length} chars)`);

    console.log('All Phase 3 live HTTP tests passed!');
  } finally {
    db.prepare('DELETE FROM users WHERE email = ?').run(testerEmail);
    await new Promise((resolve) => server.close(resolve));
  }
}

runPhase3UnitTests()
  .then(() => {
    if (process.env.TEST_LIVE === '1') {
      return runLiveHttpTests();
    }
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
