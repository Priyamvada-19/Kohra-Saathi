import { haversineKm, type RouteSegmentPoint } from './routing.ts';

function getWeatherApiBaseUrl(): string {
  const configured = process.env.WEATHER_API_BASE_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return configured;
      }
    } catch {
      // fall through to default
    }
  }
  return 'https://api.open-meteo.com/v1/forecast';
}

export interface SegmentWeatherRecord {
  segmentIndex: number;
  latitude: number;
  longitude: number;
  sourceName: string;
  dataType: 'forecast' | 'current_model_analysis' | 'unavailable';
  dataAvailability: 'available' | 'partial' | 'unavailable';
  sourceTimestampIso: string | null;
  retrievedTimestampIso: string;
  visibilityM: number | null;
  temperatureC: number | null;
  dewPointC: number | null;
  humidityPct: number | null;
  windSpeedKmh: number | null;
  precipitationMm: number | null;
  cloudCoverPct: number | null;
  weatherCode: number | null;
  weatherDescription: string;
  spatialGridDistanceKm: number | null;
  elevationM: number | null;
  errorMessage?: string;
}

export interface CurrentLocationWeather {
  latitude: number;
  longitude: number;
  sourceName: string;
  dataType: 'current_model_analysis' | 'forecast' | 'unavailable';
  availabilityStatus: 'available' | 'partial' | 'unavailable';
  observationOrForecastTime: string | null;
  retrievedAt: string;
  temperatureC: number | null;
  humidityPct: number | null;
  windSpeedKmh: number | null;
  precipitationMm: number | null;
  cloudCoverPct: number | null;
  visibilityM: number | null;
  weatherCode: number | null;
  weatherDescription: string;
  disclaimer: string;
  errorMessage?: string;
}

interface CachedHourlyBatch {
  expiresAt: number;
  retrievedTimestampIso: string;
  items: any[];
}

const batchWeatherCache = new Map<string, CachedHourlyBatch>();
const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000;

export function describeWmoCode(code: number | null): string {
  if (code === null || code === undefined) return 'Unavailable';
  if (code === 0) return 'Clear sky';
  if (code <= 3) return code === 1 ? 'Mainly clear' : code === 2 ? 'Partly cloudy' : 'Overcast';
  if (code === 45) return 'Fog';
  if (code === 48) return 'Depositing rime fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code >= 95) return 'Thunderstorm';
  return `Weather code ${code}`;
}

export function findClosestHourIndex(times: string[], targetIso: string): number {
  if (!times.length) return -1;
  const targetMs = new Date(targetIso).getTime();
  if (Number.isNaN(targetMs)) return 0;
  let bestIdx = 0;
  let bestDiff = Math.abs(new Date(times[0].endsWith('Z') ? times[0] : `${times[0]}Z`).getTime() - targetMs);
  for (let i = 1; i < times.length; i++) {
    const tMs = new Date(times[i].endsWith('Z') ? times[i] : `${times[i]}Z`).getTime();
    const diff = Math.abs(tMs - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function mapOpenMeteoItemToSegmentWeather(
  seg: RouteSegmentPoint,
  item: any,
  retrievedAt: string,
): SegmentWeatherRecord {
  const hourly = item?.hourly;
  if (!item || !hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) {
    return {
      segmentIndex: seg.segmentIndex,
      latitude: seg.latitude,
      longitude: seg.longitude,
      sourceName: 'Open-Meteo Forecast API',
      dataType: 'unavailable',
      dataAvailability: 'unavailable',
      sourceTimestampIso: null,
      retrievedTimestampIso: retrievedAt,
      visibilityM: null,
      temperatureC: null,
      dewPointC: null,
      humidityPct: null,
      windSpeedKmh: null,
      precipitationMm: null,
      cloudCoverPct: null,
      weatherCode: null,
      weatherDescription: 'Unavailable',
      spatialGridDistanceKm: null,
      elevationM: typeof item?.elevation === 'number' ? item.elevation : null,
      errorMessage: 'No hourly forecast returned for segment coordinates.',
    };
  }

  const hIdx = findClosestHourIndex(hourly.time, seg.estimatedArrivalIso);
  const rawTime = hourly.time[hIdx];
  const normalizedTime = rawTime ? new Date(rawTime.endsWith('Z') ? rawTime : `${rawTime}Z`).toISOString() : null;
  const targetMs = new Date(seg.estimatedArrivalIso).getTime();
  const slotMs = normalizedTime ? new Date(normalizedTime).getTime() : NaN;
  const outsideForecastCoverage =
    !Number.isFinite(targetMs) ||
    !Number.isFinite(slotMs) ||
    Math.abs(slotMs - targetMs) > 90 * 60 * 1000;

  if (outsideForecastCoverage) {
    return {
      segmentIndex: seg.segmentIndex,
      latitude: seg.latitude,
      longitude: seg.longitude,
      sourceName: 'Open-Meteo Forecast API',
      dataType: 'unavailable',
      dataAvailability: 'unavailable',
      sourceTimestampIso: null,
      retrievedTimestampIso: retrievedAt,
      visibilityM: null,
      temperatureC: null,
      dewPointC: null,
      humidityPct: null,
      windSpeedKmh: null,
      precipitationMm: null,
      cloudCoverPct: null,
      weatherCode: null,
      weatherDescription: 'Unavailable',
      spatialGridDistanceKm: null,
      elevationM: typeof item?.elevation === 'number' ? item.elevation : null,
      errorMessage: 'Requested arrival time falls outside the available Open-Meteo hourly forecast coverage window.',
    };
  }

  const vis = hourly.visibility?.[hIdx] ?? null;
  const temp = hourly.temperature_2m?.[hIdx] ?? null;
  const dew = hourly.dew_point_2m?.[hIdx] ?? null;
  const hum = hourly.relative_humidity_2m?.[hIdx] ?? null;
  const wind = hourly.wind_speed_10m?.[hIdx] ?? null;
  const precip = hourly.precipitation?.[hIdx] ?? null;
  const cloud = hourly.cloud_cover?.[hIdx] ?? null;
  const wmo = hourly.weather_code?.[hIdx] ?? null;

  const availability: 'available' | 'partial' | 'unavailable' =
    vis === null || hum === null ? (temp !== null || hum !== null ? 'partial' : 'unavailable') : 'available';

  const gridLat = typeof item.latitude === 'number' ? item.latitude : null;
  const gridLon = typeof item.longitude === 'number' ? item.longitude : null;
  const gridDistKm =
    gridLat !== null && gridLon !== null
      ? Math.round(haversineKm(seg.latitude, seg.longitude, gridLat, gridLon) * 10) / 10
      : null;

  const wmoNum = wmo !== null ? Number(wmo) : null;

  return {
    segmentIndex: seg.segmentIndex,
    latitude: seg.latitude,
    longitude: seg.longitude,
    sourceName: 'Open-Meteo Forecast API',
    dataType: availability === 'unavailable' ? 'unavailable' : 'forecast',
    dataAvailability: availability,
    sourceTimestampIso: normalizedTime,
    retrievedTimestampIso: retrievedAt,
    visibilityM: vis !== null ? Number(vis) : null,
    temperatureC: temp !== null ? Number(temp) : null,
    dewPointC: dew !== null ? Number(dew) : null,
    humidityPct: hum !== null ? Number(hum) : null,
    windSpeedKmh: wind !== null ? Number(wind) : null,
    precipitationMm: precip !== null ? Number(precip) : null,
    cloudCoverPct: cloud !== null ? Number(cloud) : null,
    weatherCode: wmoNum,
    weatherDescription: describeWmoCode(wmoNum),
    spatialGridDistanceKm: gridDistKm,
    elevationM: typeof item?.elevation === 'number' ? item.elevation : null,
  };
}

export async function fetchOpenMeteoForSegments(
  segments: RouteSegmentPoint[],
): Promise<SegmentWeatherRecord[]> {
  if (segments.length === 0) return [];

  const baseUrl = getWeatherApiBaseUrl();
  const lats = segments.map((s) => s.latitude.toFixed(3)).join(',');
  const lons = segments.map((s) => s.longitude.toFixed(3)).join(',');
  const cacheKey = `${baseUrl}|${lats}|${lons}`;

  const cached = batchWeatherCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return segments.map((seg, idx) => mapOpenMeteoItemToSegmentWeather(seg, cached.items[idx], cached.retrievedTimestampIso));
  }

  const retrievedAt = new Date().toISOString();
  const url = new URL(baseUrl);
  url.searchParams.set('latitude', segments.map((s) => s.latitude.toFixed(4)).join(','));
  url.searchParams.set('longitude', segments.map((s) => s.longitude.toFixed(4)).join(','));
  url.searchParams.set(
    'hourly',
    'temperature_2m,relative_humidity_2m,dew_point_2m,visibility,precipitation,wind_speed_10m,cloud_cover,weather_code',
  );
  url.searchParams.set('timezone', 'UTC');
  url.searchParams.set('forecast_days', '7');

  try {
    const resp = await fetch(url.toString(), {
      headers: { 'User-Agent': 'KohraSaathi/1.0' },
      signal: AbortSignal.timeout(12000),
    });

    if (!resp.ok) {
      throw new Error(`Open-Meteo returned HTTP ${resp.status}`);
    }

    const raw = await resp.json();
    const items: any[] = Array.isArray(raw) ? raw : [raw];

    batchWeatherCache.set(cacheKey, {
      expiresAt: Date.now() + WEATHER_CACHE_TTL_MS,
      retrievedTimestampIso: retrievedAt,
      items,
    });

    return segments.map((seg, idx) => mapOpenMeteoItemToSegmentWeather(seg, items[idx], retrievedAt));
  } catch (err) {
    const message = (err as Error).message || 'Weather provider unavailable';
    return segments.map((seg) => ({
      segmentIndex: seg.segmentIndex,
      latitude: seg.latitude,
      longitude: seg.longitude,
      sourceName: 'Open-Meteo Forecast API',
      dataType: 'unavailable',
      dataAvailability: 'unavailable',
      sourceTimestampIso: null,
      retrievedTimestampIso: retrievedAt,
      visibilityM: null,
      temperatureC: null,
      dewPointC: null,
      humidityPct: null,
      windSpeedKmh: null,
      precipitationMm: null,
      cloudCoverPct: null,
      weatherCode: null,
      weatherDescription: 'Unavailable',
      spatialGridDistanceKm: null,
      elevationM: null,
      errorMessage: message,
    }));
  }
}

export async function fetchLocationCurrentWeather(
  lat: number,
  lon: number,
): Promise<CurrentLocationWeather> {
  const retrievedAt = new Date().toISOString();
  const url = new URL(getWeatherApiBaseUrl());
  url.searchParams.set('latitude', lat.toFixed(4));
  url.searchParams.set('longitude', lon.toFixed(4));
  url.searchParams.set(
    'current',
    'temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,cloud_cover,weather_code',
  );
  url.searchParams.set('hourly', 'visibility');
  url.searchParams.set('forecast_days', '1');
  url.searchParams.set('timezone', 'UTC');

  try {
    const resp = await fetch(url.toString(), {
      headers: { 'User-Agent': 'KohraSaathi/1.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      throw new Error(`Open-Meteo returned HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as any;
    const curr = data?.current;
    if (!curr) {
      throw new Error('Open-Meteo returned no current weather block.');
    }

    const currTimeIso = curr.time ? new Date(curr.time.endsWith('Z') ? curr.time : `${curr.time}Z`).toISOString() : null;
    let visM: number | null = null;
    if (Array.isArray(data?.hourly?.time) && Array.isArray(data?.hourly?.visibility) && currTimeIso) {
      const idx = findClosestHourIndex(data.hourly.time, currTimeIso);
      if (idx >= 0 && data.hourly.visibility[idx] !== null && data.hourly.visibility[idx] !== undefined) {
        visM = Number(data.hourly.visibility[idx]);
      }
    }

    const wmo = curr.weather_code !== undefined && curr.weather_code !== null ? Number(curr.weather_code) : null;
    return {
      latitude: lat,
      longitude: lon,
      sourceName: 'Open-Meteo Weather API',
      dataType: 'current_model_analysis',
      availabilityStatus: visM !== null ? 'available' : 'partial',
      observationOrForecastTime: currTimeIso,
      retrievedAt,
      temperatureC: curr.temperature_2m ?? null,
      humidityPct: curr.relative_humidity_2m ?? null,
      windSpeedKmh: curr.wind_speed_10m ?? null,
      precipitationMm: curr.precipitation ?? null,
      cloudCoverPct: curr.cloud_cover ?? null,
      visibilityM: visM,
      weatherCode: wmo,
      weatherDescription: describeWmoCode(wmo),
      disclaimer:
        'Open-Meteo current conditions & hourly visibility come from numerical weather model analysis, not a roadside visibility sensor.',
    };
  } catch (err) {
    return {
      latitude: lat,
      longitude: lon,
      sourceName: 'Open-Meteo Weather API',
      dataType: 'unavailable',
      availabilityStatus: 'unavailable',
      observationOrForecastTime: null,
      retrievedAt,
      temperatureC: null,
      humidityPct: null,
      windSpeedKmh: null,
      precipitationMm: null,
      cloudCoverPct: null,
      visibilityM: null,
      weatherCode: null,
      weatherDescription: 'Unavailable',
      disclaimer: 'Weather data could not be retrieved from Open-Meteo.',
      errorMessage: (err as Error).message,
    };
  }
}
