import crypto from 'node:crypto';
import { getDataStore, type DbHazard, type DbJourney } from './db.ts';
import { fetchOpenMeteoForSegments } from './integrations/weather.ts';
import { runPythonRiskEngine, type EngineSegmentPayload } from './integrations/pythonEngine.ts';
import { haversineKm, type RouteSegmentPoint } from './integrations/routing.ts';

function filterHazardsNearPoint(rows: DbHazard[], lat: number, lon: number, radiusKm = 18) {
  return rows
    .map((h) => ({
      ...h,
      distance_km: haversineKm(lat, lon, Number(h.latitude), Number(h.longitude)),
    }))
    .filter((h) => h.distance_km <= radiusKm);
}

export async function getActiveHazardsNearPoint(lat: number, lon: number, radiusKm = 18) {
  const nowIso = new Date().toISOString();
  const rows = await getDataStore().hazards.listActive(nowIso, 250);
  return filterHazardsNearPoint(rows, lat, lon, radiusKm);
}

export async function assessRouteSegmentsWithEngine(params: {
  segments: RouteSegmentPoint[];
  travelMode: 'car' | 'bus' | 'two_wheeler' | 'other';
}) {
  const nowIso = new Date().toISOString();
  const [weatherRecords, activeHazards] = await Promise.all([
    fetchOpenMeteoForSegments(params.segments),
    getDataStore().hazards.listActive(nowIso, 250),
  ]);

  const enginePayload: EngineSegmentPayload[] = params.segments.map((seg, idx) => {
    const w = weatherRecords[idx];
    const nearbyHazards = filterHazardsNearPoint(activeHazards, seg.latitude, seg.longitude, 18).map((h) => ({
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

async function createDeduplicatedAlert(params: {
  userId: string;
  journeyId: string;
  alertType: string;
  journeyTitle: string;
  triggeringCondition: string;
  sourceTimestamp: string;
  dedupeKey: string;
  channel: string;
}) {
  return getDataStore().alerts.createDeduplicated({
    id: crypto.randomUUID(),
    userId: params.userId,
    journeyId: params.journeyId,
    alertType: params.alertType,
    journeyTitle: params.journeyTitle,
    triggeringCondition: params.triggeringCondition,
    sourceTimestamp: params.sourceTimestamp,
    dedupeKey: params.dedupeKey,
    deliveryChannel: params.channel,
    createdAtIso: new Date().toISOString(),
  });
}

export async function runMonitorCheckForJourney(journeyRow: DbJourney | any) {
  const store = getDataStore();
  const user = await store.users.findById(journeyRow.user_id);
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
    await store.journeys.updateMonitorCheckOnly(user.id, journeyRow.id, nowIso);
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
    const created = await createDeduplicatedAlert({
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
    const created = await createDeduplicatedAlert({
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
    const created = await createDeduplicatedAlert({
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

  await store.journeys.updateAssessmentForUser(user.id, journeyRow.id, {
    lastRiskScore: newScore,
    lastRiskCategory: assessment.risk_category,
    lastConfidenceScore: assessment.confidence_score,
    lastAssessmentJson: JSON.stringify(assessment),
    lastCheckedAtIso: nowIso,
    updatedAtIso: nowIso,
  });

  return { assessment, alertsCreated };
}

export async function runScheduledMonitoringCycle(options?: { ignoreInterval?: boolean }) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const monitored = await getDataStore().journeys.listActiveMonitored(nowIso);

  let evaluated = 0;
  let skippedInterval = 0;
  let alertsCreated = 0;
  let errors = 0;

  for (const j of monitored) {
    if (!options?.ignoreInterval && j.last_checked_at) {
      const intervalMs = Math.max(15, Number(j.monitor_interval_min || 60)) * 60 * 1000;
      const elapsedMs = nowMs - new Date(j.last_checked_at).getTime();
      if (Number.isFinite(elapsedMs) && elapsedMs < intervalMs - 30_000) {
        skippedInterval++;
        continue;
      }
    }
    try {
      const res = await runMonitorCheckForJourney(j);
      evaluated++;
      if (res && typeof res.alertsCreated === 'number') {
        alertsCreated += res.alertsCreated;
      }
    } catch (err) {
      errors++;
      console.error(`Scheduled monitor check failed for journey ${j.id}:`, (err as Error).message || err);
    }
  }

  return {
    checkedAt: nowIso,
    totalMonitored: monitored.length,
    evaluated,
    skippedInterval,
    alertsCreated,
    errors,
  };
}

export function startLocalMonitoringScheduler() {
  // Mirrors Amazon EventBridge periodic evaluation in local development mode every 15 minutes
  const INTERVAL_MS = 15 * 60 * 1000;
  setInterval(async () => {
    try {
      await runScheduledMonitoringCycle();
    } catch (err) {
      console.error('Scheduled monitor cycle error:', err);
    }
  }, INTERVAL_MS);
}
