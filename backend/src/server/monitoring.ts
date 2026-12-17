import crypto from 'node:crypto';
import { db } from './db.ts';
import { fetchOpenMeteoForSegments } from './integrations/weather.ts';
import { runPythonRiskEngine, type EngineSegmentPayload } from './integrations/pythonEngine.ts';
import { haversineKm, type RouteSegmentPoint } from './integrations/routing.ts';

export function getActiveHazardsNearPoint(lat: number, lon: number, radiusKm = 18) {
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare('SELECT * FROM hazards WHERE expires_at > ? ORDER BY reported_at DESC')
    .all(nowIso) as Array<any>;

  return rows
    .map((h) => ({
      ...h,
      distance_km: haversineKm(lat, lon, Number(h.latitude), Number(h.longitude)),
    }))
    .filter((h) => h.distance_km <= radiusKm);
}

export async function assessRouteSegmentsWithEngine(params: {
  segments: RouteSegmentPoint[];
  travelMode: 'car' | 'bus' | 'two_wheeler' | 'other';
}) {
  const weatherRecords = await fetchOpenMeteoForSegments(params.segments);

  const enginePayload: EngineSegmentPayload[] = params.segments.map((seg, idx) => {
    const w = weatherRecords[idx];
    const nearbyHazards = getActiveHazardsNearPoint(seg.latitude, seg.longitude, 18).map((h) => ({
      category: String(h.category),
      severity: String(h.severity),
      distance_km: Math.round(h.distance_km * 10) / 10,
      reported_at_iso: String(h.reported_at),
      verified_count: 1,
    }));

    return {
      segment_index: seg.segmentIndex,
      latitude: seg.latitude,
      longitude: seg.longitude,
      label: seg.label,
      travel_mode: params.travelMode,
      estimated_arrival_iso: seg.estimatedArrivalIso,
      distance_from_start_km: seg.distanceFromStartKm,
      visibility_m: w?.visibilityM ?? null,
      temperature_c: w?.temperatureC ?? null,
      dew_point_c: w?.dewPointC ?? null,
      humidity_pct: w?.humidityPct ?? null,
      wind_speed_kmh: w?.windSpeedKmh ?? null,
      precipitation_mm: w?.precipitationMm ?? null,
      cloud_cover_pct: w?.cloudCoverPct ?? null,
      weather_code: w?.weatherCode ?? null,
      weather_description: w?.weatherDescription ?? null,
      source_name: w?.sourceName || 'Open-Meteo Forecast API',
      data_type: w?.dataType || 'unavailable',
      data_availability: w?.dataAvailability || 'unavailable',
      source_timestamp_iso: w?.sourceTimestampIso || null,
      retrieved_timestamp_iso: w?.retrievedTimestampIso || new Date().toISOString(),
      spatial_grid_distance_km: w?.spatialGridDistanceKm ?? null,
      reported_hazards: nearbyHazards,
      elevation_m: w?.elevationM ?? null,
    };
  });

  const assessment = await runPythonRiskEngine(enginePayload);
  return { assessment, weatherRecords };
}

function createDeduplicatedAlert(params: {
  userId: string;
  journeyId: string;
  alertType: string;
  journeyTitle: string;
  triggeringCondition: string;
  sourceTimestamp: string;
  dedupeKey: string;
  channel: string;
}) {
  const existing = db
    .prepare('SELECT id FROM alerts WHERE user_id = ? AND dedupe_key = ?')
    .get(params.userId, params.dedupeKey);
  if (existing) {
    return null;
  }
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO alerts (id, user_id, journey_id, alert_type, journey_title, triggering_condition, source_timestamp, dedupe_key, is_read, delivery_channel, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(
    id,
    params.userId,
    params.journeyId,
    params.alertType,
    params.journeyTitle,
    params.triggeringCondition,
    params.sourceTimestamp,
    params.dedupeKey,
    params.channel,
    createdAt,
  );
  return { id, createdAt };
}

export async function runMonitorCheckForJourney(journeyRow: any) {
  const user = db
    .prepare('SELECT id, email, risk_alert_threshold, alert_email_enabled, alert_inapp_enabled FROM users WHERE id = ?')
    .get(journeyRow.user_id) as any;
  if (!user) return null;

  const prevAssessment = journeyRow.last_assessment_json ? JSON.parse(journeyRow.last_assessment_json) : null;
  const prevSegments: RouteSegmentPoint[] = (prevAssessment?.segments || []).map((s: any) => ({
    segmentIndex: s.segment_index,
    latitude: s.latitude,
    longitude: s.longitude,
    label: s.label,
    distanceFromStartKm: s.distance_from_start_km,
    estimatedArrivalIso: s.estimated_arrival_iso,
  }));

  if (prevSegments.length === 0) return null;

  const { assessment } = await assessRouteSegmentsWithEngine({
    segments: prevSegments,
    travelMode: journeyRow.travel_mode,
  });

  const nowIso = new Date().toISOString();
  // Only persist/alert if fresh assessment succeeded (incomplete assessments never trigger false risk-change alerts)
  if (assessment.assessment_status === 'incomplete' || assessment.risk_score === null) {
    db.prepare('UPDATE journeys SET last_checked_at = ?, updated_at = ? WHERE id = ?').run(
      nowIso,
      nowIso,
      journeyRow.id,
    );
    return { assessment, alertsCreated: 0 };
  }

  const prevScore = typeof journeyRow.last_risk_score === 'number' ? journeyRow.last_risk_score : null;
  const newScore = Number(assessment.risk_score);
  const threshold = Number(user.risk_alert_threshold || 45);
  const bucketHour = nowIso.slice(0, 13);
  let alertsCreated = 0;

  const channel = process.env.AWS_SNS_TOPIC_ARN?.trim() && user.alert_email_enabled ? 'in_app+sns' : 'in_app';

  // 1. Significant risk increase alert (>= 12 points jump or crossing user threshold)
  if (prevScore !== null && newScore - prevScore >= 12) {
    const created = createDeduplicatedAlert({
      userId: user.id,
      journeyId: journeyRow.id,
      alertType: 'Risk Escalation',
      journeyTitle: journeyRow.title,
      triggeringCondition: `Risk score rose from ${prevScore}/100 to ${newScore}/100 (${assessment.risk_category}).`,
      sourceTimestamp: assessment.last_updated_iso,
      dedupeKey: `${journeyRow.id}:escalation:${bucketHour}:${assessment.risk_category}`,
      channel,
    });
    if (created) alertsCreated++;
  } else if (newScore >= threshold) {
    const created = createDeduplicatedAlert({
      userId: user.id,
      journeyId: journeyRow.id,
      alertType: 'Threshold Alert',
      journeyTitle: journeyRow.title,
      triggeringCondition: `Route risk (${newScore}/100 · ${assessment.risk_category}) exceeds your ${threshold}/100 alert threshold.`,
      sourceTimestamp: assessment.last_updated_iso,
      dedupeKey: `${journeyRow.id}:threshold:${bucketHour}:${assessment.risk_category}`,
      channel,
    });
    if (created) alertsCreated++;
  }

  // 2. Departure reminder (within 3 hours before departure)
  const msUntilDep = new Date(journeyRow.departure_iso).getTime() - Date.now();
  if (msUntilDep > 0 && msUntilDep <= 3 * 60 * 60 * 1000) {
    const created = createDeduplicatedAlert({
      userId: user.id,
      journeyId: journeyRow.id,
      alertType: 'Departure Reminder',
      journeyTitle: journeyRow.title,
      triggeringCondition: `Departure within 3 hours. Latest forecast-supported risk: ${newScore}/100 (${assessment.risk_category}).`,
      sourceTimestamp: assessment.last_updated_iso,
      dedupeKey: `${journeyRow.id}:reminder:${journeyRow.departure_iso.slice(0, 13)}`,
      channel,
    });
    if (created) alertsCreated++;
  }

  db.prepare(
    `UPDATE journeys
     SET last_risk_score = ?, last_risk_category = ?, last_confidence_score = ?, last_assessment_json = ?, last_checked_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    newScore,
    assessment.risk_category,
    assessment.confidence_score,
    JSON.stringify(assessment),
    nowIso,
    nowIso,
    journeyRow.id,
  );

  return { assessment, alertsCreated };
}

export function startLocalMonitoringScheduler() {
  // Mirrors Amazon EventBridge periodic evaluation in local development mode every 15 minutes
  const INTERVAL_MS = 15 * 60 * 1000;
  setInterval(async () => {
    try {
      const nowIso = new Date().toISOString();
      const monitored = db
        .prepare('SELECT * FROM journeys WHERE monitoring_enabled = 1 AND departure_iso > ?')
        .all(nowIso) as Array<any>;
      for (const j of monitored) {
        await runMonitorCheckForJourney(j);
      }
    } catch (err) {
      console.error('Scheduled monitor cycle error:', err);
    }
  }, INTERVAL_MS);
}
