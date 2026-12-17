import { isWithinIndiaBounds, reverseGeocodeLabel } from './geocode.ts';

export interface RouteSegmentPoint {
  segmentIndex: number;
  latitude: number;
  longitude: number;
  label: string;
  distanceFromStartKm: number;
  estimatedArrivalIso: string;
}

export interface CalculatedRoute {
  provider: string;
  isFallback: boolean;
  providerNotice: string;
  distanceKm: number;
  durationMin: number;
  geometry: Array<[number, number]>; // [lat, lon] pairs for Leaflet
  segments: RouteSegmentPoint[];
}

interface CachedRawRoute {
  expiresAt: number;
  distanceKm: number;
  durationMin: number;
  geometry: Array<[number, number]>;
  provider: string;
  isFallback: boolean;
  providerNotice: string;
  midpointLabel: string | null;
}

const routeCache = new Map<string, CachedRawRoute>();
const ROUTE_CACHE_TTL_MS = 15 * 60 * 1000;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function sampleRouteSegments(
  coordsLatLon: Array<[number, number]>,
  totalDistanceKm: number,
  totalDurationMin: number,
  departureIso: string,
  originLabel: string,
  destinationLabel: string,
  midpointLabel: string | null = null,
): RouteSegmentPoint[] {
  if (coordsLatLon.length === 0) return [];

  const departureMs = new Date(departureIso).getTime();
  if (Number.isNaN(departureMs)) {
    throw new Error('Invalid departure timestamp for route segmentation.');
  }

  const cumDist: number[] = [0];
  for (let i = 1; i < coordsLatLon.length; i++) {
    const prev = coordsLatLon[i - 1];
    const curr = coordsLatLon[i];
    cumDist.push(cumDist[i - 1] + haversineKm(prev[0], prev[1], curr[0], curr[1]));
  }
  const geomTotal = cumDist[cumDist.length - 1] || totalDistanceKm || 1;

  // Choose 3 to 9 geographic checkpoints depending on route distance
  const desiredCount = Math.min(9, Math.max(3, Math.round(totalDistanceKm / 55) + 1));

  const segments: RouteSegmentPoint[] = [];
  const midIdx = Math.floor(desiredCount / 2);

  for (let s = 0; s < desiredCount; s++) {
    const fraction = desiredCount === 1 ? 0 : s / (desiredCount - 1);
    const targetGeomDist = fraction * geomTotal;

    let bestIdx = 0;
    for (let i = 0; i < cumDist.length; i++) {
      if (cumDist[i] >= targetGeomDist) {
        bestIdx = i;
        break;
      }
      bestIdx = i;
    }

    const [lat, lon] = coordsLatLon[bestIdx];
    const distKm = Math.round(fraction * totalDistanceKm * 10) / 10;
    const arrivalMs = departureMs + fraction * totalDurationMin * 60 * 1000;
    const estimatedArrivalIso = new Date(arrivalMs).toISOString();

    let label: string;
    if (s === 0) {
      label = originLabel.split(',')[0].trim();
    } else if (s === desiredCount - 1) {
      label = destinationLabel.split(',')[0].trim();
    } else if (s === midIdx && midpointLabel) {
      label = `${midpointLabel} (km ${Math.round(distKm)})`;
    } else {
      label = `km ${Math.round(distKm)} (${lat.toFixed(2)}°N, ${lon.toFixed(2)}°E)`;
    }

    segments.push({
      segmentIndex: s,
      latitude: lat,
      longitude: lon,
      label,
      distanceFromStartKm: distKm,
      estimatedArrivalIso,
    });
  }

  return segments;
}

async function routeWithGoogle(
  originLat: number,
  originLon: number,
  destLat: number,
  destLon: number,
  travelMode: string,
): Promise<{ distanceKm: number; durationMin: number; geometry: Array<[number, number]>; provider: string; isFallback: boolean; providerNotice: string }> {
  const apiKey = process.env.GOOGLE_ROUTES_API_KEY?.trim();
  if (!apiKey) throw new Error('GOOGLE_ROUTES_API_KEY is not configured.');

  const googleMode = travelMode === 'two_wheeler' ? 'TWO_WHEELER' : 'DRIVE';
  const resp = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters,routes.polyline.geoJsonLinestring',
    },
    body: JSON.stringify({
      origin: { location: { latLng: { latitude: originLat, longitude: originLon } } },
      destination: { location: { latLng: { latitude: destLat, longitude: destLon } } },
      travelMode: googleMode,
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!resp.ok) {
    throw new Error(`Google Routes API failed with HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as any;
  const route = data?.routes?.[0];
  if (!route) {
    throw new Error('Google Routes API returned no route between selected locations.');
  }

  const distanceKm = Number(route.distanceMeters || 0) / 1000;
  const durationSec = Number(String(route.duration || '0s').replace('s', ''));
  const durationMin = durationSec / 60;
  const rawCoords: Array<[number, number]> = route.polyline?.geoJsonLinestring?.coordinates || [];
  const geometry: Array<[number, number]> = rawCoords.map(([lon, lat]) => [lat, lon]);

  return {
    distanceKm,
    durationMin,
    geometry,
    provider: 'Google Routes API',
    isFallback: false,
    providerNotice: 'Production Google Routes API geometry and travel duration.',
  };
}

async function routeWithORS(
  originLat: number,
  originLon: number,
  destLat: number,
  destLon: number,
): Promise<{ distanceKm: number; durationMin: number; geometry: Array<[number, number]>; provider: string; isFallback: boolean; providerNotice: string }> {
  const apiKey = process.env.ORS_API_KEY?.trim();
  if (!apiKey) throw new Error('ORS_API_KEY is not configured.');

  const resp = await fetch('https://api.openrouteservice.org/v2/directions/driving-car/geojson', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: apiKey,
    },
    body: JSON.stringify({
      coordinates: [
        [originLon, originLat],
        [destLon, destLat],
      ],
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!resp.ok) {
    throw new Error(`OpenRouteService returned HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as any;
  const feat = data?.features?.[0];
  if (!feat) {
    throw new Error('OpenRouteService returned no route between selected locations.');
  }
  const summary = feat.properties?.summary || {};
  const rawCoords: Array<[number, number]> = feat.geometry?.coordinates || [];
  return {
    distanceKm: Number(summary.distance || 0) / 1000,
    durationMin: Number(summary.duration || 0) / 60,
    geometry: rawCoords.map(([lon, lat]) => [lat, lon]),
    provider: 'OpenRouteService',
    isFallback: false,
    providerNotice: 'Routed via OpenRouteService API.',
  };
}

async function routeWithOSRM(
  originLat: number,
  originLon: number,
  destLat: number,
  destLon: number,
): Promise<{ distanceKm: number; durationMin: number; geometry: Array<[number, number]>; provider: string; isFallback: boolean; providerNotice: string }> {
  const baseUrl = (process.env.OSRM_BASE_URL || 'https://router.project-osrm.org').replace(/\/$/, '');
  const url = `${baseUrl}/route/v1/driving/${originLon},${originLat};${destLon},${destLat}?overview=full&geometries=geojson`;

  const resp = await fetch(url, {
    headers: { 'User-Agent': 'KohraSaathi/1.0' },
    signal: AbortSignal.timeout(12000),
  });
  if (!resp.ok) {
    throw new Error(`Routing service (${baseUrl}) returned HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as any;
  const route = data?.routes?.[0];
  if (!route || !route.geometry?.coordinates?.length) {
    throw new Error('No drivable road route was found between the selected locations.');
  }
  const rawCoords: Array<[number, number]> = route.geometry.coordinates;
  const isPublicDemo = baseUrl.includes('router.project-osrm.org');

  return {
    distanceKm: Number(route.distance || 0) / 1000,
    durationMin: Number(route.duration || 0) / 60,
    geometry: rawCoords.map(([lon, lat]) => [lat, lon]),
    provider: isPublicDemo ? 'OSRM Demo Server' : 'OSRM Private Instance',
    isFallback: false,
    providerNotice: isPublicDemo
      ? 'Development routing via public OSRM server. Configure GOOGLE_ROUTES_API_KEY, MAPPLS_API_KEY, or a dedicated OSRM_BASE_URL for production.'
      : 'Routed via configured OSRM server.',
  };
}

export async function calculateIndiaRoute(params: {
  originLat: number;
  originLon: number;
  originLabel: string;
  destLat: number;
  destLon: number;
  destinationLabel: string;
  travelMode: 'car' | 'bus' | 'two_wheeler' | 'other';
  departureIso: string;
}): Promise<CalculatedRoute> {
  if (!Number.isFinite(params.originLat) || !Number.isFinite(params.originLon)) {
    throw new Error('Starting coordinates are invalid.');
  }
  if (!Number.isFinite(params.destLat) || !Number.isFinite(params.destLon)) {
    throw new Error('Destination coordinates are invalid.');
  }
  if (!isWithinIndiaBounds(params.originLat, params.originLon)) {
    throw new Error('Starting location coordinates fall outside supported India boundaries.');
  }
  if (!isWithinIndiaBounds(params.destLat, params.destLon)) {
    throw new Error('Destination coordinates fall outside supported India boundaries.');
  }
  const depDate = new Date(params.departureIso);
  if (Number.isNaN(depDate.getTime())) {
    throw new Error('Departure date/time is invalid.');
  }
  if (haversineKm(params.originLat, params.originLon, params.destLat, params.destLon) < 0.5) {
    throw new Error('Starting location and destination must be at least 500 meters apart.');
  }

  const configured = (process.env.ROUTING_PROVIDER || '').toLowerCase();
  const cacheKey = `${configured}:${params.travelMode}:${params.originLat.toFixed(4)},${params.originLon.toFixed(4)}->${params.destLat.toFixed(4)},${params.destLon.toFixed(4)}`;

  const cached = routeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    const segments = sampleRouteSegments(
      cached.geometry,
      cached.distanceKm,
      cached.durationMin,
      depDate.toISOString(),
      params.originLabel,
      params.destinationLabel,
      cached.midpointLabel,
    );
    return {
      provider: cached.provider,
      isFallback: cached.isFallback,
      providerNotice: cached.providerNotice,
      distanceKm: cached.distanceKm,
      durationMin: cached.durationMin,
      geometry: cached.geometry,
      segments,
    };
  }

  let rawRoute;
  if (configured === 'google_routes') {
    rawRoute = await routeWithGoogle(
      params.originLat,
      params.originLon,
      params.destLat,
      params.destLon,
      params.travelMode,
    );
  } else if (configured === 'ors') {
    rawRoute = await routeWithORS(params.originLat, params.originLon, params.destLat, params.destLon);
  } else if (configured === 'osrm') {
    rawRoute = await routeWithOSRM(params.originLat, params.originLon, params.destLat, params.destLon);
  } else if (process.env.GOOGLE_ROUTES_API_KEY?.trim()) {
    try {
      rawRoute = await routeWithGoogle(
        params.originLat,
        params.originLon,
        params.destLat,
        params.destLon,
        params.travelMode,
      );
    } catch (err) {
      rawRoute = await routeWithOSRM(params.originLat, params.originLon, params.destLat, params.destLon);
      rawRoute.isFallback = true;
      rawRoute.provider = `${rawRoute.provider} (Fallback)`;
      rawRoute.providerNotice = `${(err as Error).message}. Routed via OSRM fallback.`;
    }
  } else if (process.env.ORS_API_KEY?.trim()) {
    rawRoute = await routeWithORS(params.originLat, params.originLon, params.destLat, params.destLon);
  } else {
    rawRoute = await routeWithOSRM(params.originLat, params.originLon, params.destLat, params.destLon);
  }

  let adjustedDurationMin = rawRoute.durationMin;
  if (params.travelMode === 'bus') {
    adjustedDurationMin = rawRoute.durationMin * 1.18;
  } else if (params.travelMode === 'two_wheeler') {
    adjustedDurationMin = rawRoute.durationMin * 1.12;
  }

  const distRounded = Math.round(rawRoute.distanceKm * 10) / 10;
  const durRounded = Math.round(adjustedDurationMin);

  let compactGeom = rawRoute.geometry;
  if (compactGeom.length > 450) {
    const step = Math.ceil(compactGeom.length / 450);
    compactGeom = compactGeom.filter((_, idx) => idx % step === 0 || idx === rawRoute.geometry.length - 1);
  }

  let segments = sampleRouteSegments(
    compactGeom,
    distRounded,
    durRounded,
    depDate.toISOString(),
    params.originLabel,
    params.destinationLabel,
  );

  let midpointLabel: string | null = null;
  if (segments.length >= 3) {
    const midIdx = Math.floor(segments.length / 2);
    midpointLabel = await reverseGeocodeLabel(segments[midIdx].latitude, segments[midIdx].longitude);
    if (midpointLabel) {
      segments[midIdx].label = `${midpointLabel} (km ${Math.round(segments[midIdx].distanceFromStartKm)})`;
    }
  }

  routeCache.set(cacheKey, {
    expiresAt: Date.now() + ROUTE_CACHE_TTL_MS,
    distanceKm: distRounded,
    durationMin: durRounded,
    geometry: compactGeom,
    provider: rawRoute.provider,
    isFallback: rawRoute.isFallback,
    providerNotice: rawRoute.providerNotice,
    midpointLabel,
  });

  return {
    provider: rawRoute.provider,
    isFallback: rawRoute.isFallback,
    providerNotice: rawRoute.providerNotice,
    distanceKm: distRounded,
    durationMin: durRounded,
    geometry: compactGeom,
    segments,
  };
}
