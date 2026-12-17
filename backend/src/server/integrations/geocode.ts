export interface IndiaPlaceResult {
  id: string;
  displayName: string;
  shortName: string;
  state: string;
  district: string;
  postcode: string;
  placeType: string;
  latitude: number;
  longitude: number;
  source: string;
}

const searchCache = new Map<string, { expiresAt: number; results: IndiaPlaceResult[] }>();
let lastNominatimCallMs = 0;

export function isWithinIndiaBounds(lat: number, lon: number): boolean {
  return lat >= 6.0 && lat <= 37.6 && lon >= 68.0 && lon <= 97.6;
}

function getGeocodingApiUrl(): string {
  const configured = process.env.GEOCODING_API_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return configured;
      }
    } catch {
      // fallback below
    }
  }
  return 'https://geocoding-api.open-meteo.com/v1/search';
}

async function searchOpenMeteoIndia(query: string): Promise<IndiaPlaceResult[]> {
  const url = new URL(getGeocodingApiUrl());
  url.searchParams.set('name', query);
  url.searchParams.set('count', '8');
  url.searchParams.set('language', 'en');
  url.searchParams.set('format', 'json');
  url.searchParams.set('countryCode', 'IN');

  const response = await fetch(url.toString(), {
    headers: { 'User-Agent': 'KohraSaathi/1.0' },
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    throw new Error(`Open-Meteo Geocoding API returned HTTP ${response.status}`);
  }

  const data = (await response.json()) as { results?: Array<any> };
  const items = Array.isArray(data?.results) ? data.results : [];

  return items
    .filter((item) => item.country_code === 'IN')
    .map((item) => {
      const lat = Number(item.latitude);
      const lon = Number(item.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

      const state = String(item.admin1 || '');
      const district = String(item.admin2 || '');
      const tehsil = String(item.admin3 || '');
      const parts = [String(item.name), tehsil, district, state, 'India'].filter(Boolean);

      return {
        id: `om-${item.id}`,
        displayName: Array.from(new Set(parts)).join(', '),
        shortName: String(item.name),
        state,
        district,
        postcode: '',
        placeType: String(item.feature_code || 'place'),
        latitude: lat,
        longitude: lon,
        source: 'Open-Meteo Geocoding API',
      };
    })
    .filter((x): x is IndiaPlaceResult => x !== null);
}

async function searchNominatimIndia(query: string): Promise<IndiaPlaceResult[]> {
  // Respect OSM Nominatim 1 req/sec policy
  const elapsed = Date.now() - lastNominatimCallMs;
  if (elapsed < 1050) {
    await new Promise((r) => setTimeout(r, 1050 - elapsed));
  }
  lastNominatimCallMs = Date.now();

  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', query);
  url.searchParams.set('countrycodes', 'in');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('limit', '8');

  const userAgent = process.env.NOMINATIM_USER_AGENT || 'KohraSaathi/1.0 (contact@kohrasaathi.in)';

  const response = await fetch(url.toString(), {
    headers: {
      'User-Agent': userAgent,
      'Accept-Language': 'en-IN,en;q=0.9,hi;q=0.8',
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`Geocoding provider returned HTTP ${response.status}`);
  }

  const items = (await response.json()) as Array<any>;
  return items
    .map((item) => {
      const lat = Number(item.lat);
      const lon = Number(item.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      const addr = item.address || {};
      const shortName =
        addr.city ||
        addr.town ||
        addr.village ||
        addr.suburb ||
        addr.county ||
        addr.state_district ||
        item.name ||
        String(item.display_name).split(',')[0];

      return {
        id: `osm-${item.place_id}`,
        displayName: String(item.display_name),
        shortName: String(shortName),
        state: String(addr.state || ''),
        district: String(addr.state_district || addr.county || ''),
        postcode: String(addr.postcode || ''),
        placeType: String(item.type || item.class || 'place'),
        latitude: lat,
        longitude: lon,
        source: 'OpenStreetMap Nominatim',
      };
    })
    .filter((x): x is IndiaPlaceResult => x !== null);
}

export async function searchIndianLocations(rawQuery: string): Promise<IndiaPlaceResult[]> {
  const query = rawQuery.trim();
  if (query.length < 2) {
    return [];
  }

  const cacheKey = query.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.results;
  }

  const isPinCode = /^\d{6}$/.test(query);
  let results: IndiaPlaceResult[] = [];

  if (!isPinCode) {
    try {
      results = await searchOpenMeteoIndia(query);
    } catch {
      results = [];
    }
  }

  // Fallback to OSM Nominatim for 6-digit Indian PIN codes, addresses, or localities absent from GeoNames
  if (results.length === 0) {
    results = await searchNominatimIndia(query);
  }

  searchCache.set(cacheKey, {
    expiresAt: Date.now() + 5 * 60 * 1000,
    results,
  });

  return results;
}

export async function reverseGeocodeLabel(lat: number, lon: number): Promise<string | null> {
  try {
    const elapsed = Date.now() - lastNominatimCallMs;
    if (elapsed < 1050) {
      return null;
    }
    lastNominatimCallMs = Date.now();
    const url = new URL('https://nominatim.openstreetmap.org/reverse');
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lon));
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('zoom', '10');

    const response = await fetch(url.toString(), {
      headers: {
        'User-Agent': process.env.NOMINATIM_USER_AGENT || 'KohraSaathi/1.0 (contact@kohrasaathi.in)',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as any;
    const addr = data?.address || {};
    const locality = addr.city || addr.town || addr.village || addr.county || addr.state_district;
    const state = addr.state;
    if (locality && state) return `${locality}, ${state}`;
    if (locality) return String(locality);
    return null;
  } catch {
    return null;
  }
}
