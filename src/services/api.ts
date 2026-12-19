import type {
  AlertItem,
  AuthModeInfo,
  CurrentWeatherData,
  HazardReport,
  IndiaPlace,
  JourneyAssessment,
  RouteInfo,
  SavedJourney,
  SimulationResponse,
  TravelMode,
  UserProfile,
} from '../types/kohra';

// In-memory session token store (never persisted to localStorage or sessionStorage)
let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function getConfiguredApiBaseUrl(): string {
  const raw = (import.meta.env?.VITE_API_BASE_URL as string | undefined) || '';
  return raw.trim();
}

export function buildApiUrl(path: string, baseUrl: string = getConfiguredApiBaseUrl()): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const trimmedBase = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmedBase) {
    return normalizedPath;
  }
  if (trimmedBase.endsWith('/api') && (normalizedPath === '/api' || normalizedPath.startsWith('/api/'))) {
    return `${trimmedBase.slice(0, -4)}${normalizedPath}`;
  }
  return `${trimmedBase}${normalizedPath}`;
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const response = await fetch(buildApiUrl(path), { ...init, headers });
  const text = await response.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!response.ok) {
    const err = new Error(data?.error || `Request failed with status ${response.status}`) as Error & {
      status?: number;
      data?: any;
    };
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data as T;
}

export const api = {
  health: () =>
    apiFetch<{
      status: string;
      timestamp: string;
      authMode: AuthModeInfo;
      integrations: {
        weather: string;
        geocoding: string;
        routing: string;
        geminiConfigured: boolean;
        emailConfigured?: boolean;
        emailProvider?: string;
        awsDynamoConfigured: boolean;
        awsSnsConfigured: boolean;
      };
    }>('/api/health'),

  register: (payload: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
    phone?: string;
    privacyConsent: boolean;
    preferredLanguage?: string;
  }) =>
    apiFetch<{
      message: string;
      email: string;
      requiresVerification: boolean;
      emailSent?: boolean;
      expiresAt?: string;
      expiresInSeconds?: number;
      resendCooldownSeconds?: number;
      authMode: AuthModeInfo;
    }>('/api/auth/register', { method: 'POST', body: JSON.stringify(payload) }),

  verifyEmail: (payload: { email: string; code: string }) =>
    apiFetch<{ message: string; token: string; user: UserProfile; authMode: AuthModeInfo }>(
      '/api/auth/verify-email',
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  resendVerification: (email: string) =>
    apiFetch<{
      message: string;
      emailSent?: boolean;
      expiresAt?: string;
      expiresInSeconds?: number;
      resendCooldownSeconds?: number;
      authMode: AuthModeInfo;
    }>('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email }) }),

  resendCode: (email: string) =>
    apiFetch<{
      message: string;
      emailSent?: boolean;
      expiresAt?: string;
      expiresInSeconds?: number;
      resendCooldownSeconds?: number;
      authMode: AuthModeInfo;
    }>('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email }) }),

  login: (payload: { email: string; password: string }) =>
    apiFetch<{ token: string; user: UserProfile; authMode: AuthModeInfo }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  forgotPassword: (email: string) =>
    apiFetch<{
      message: string;
      emailSent?: boolean;
      expiresInSeconds?: number;
      resendCooldownSeconds?: number;
      authMode: AuthModeInfo;
    }>('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) }),

  resendPasswordReset: (email: string) =>
    apiFetch<{
      message: string;
      emailSent?: boolean;
      expiresInSeconds?: number;
      resendCooldownSeconds?: number;
      authMode: AuthModeInfo;
    }>('/api/auth/resend-password-reset', { method: 'POST', body: JSON.stringify({ email }) }),

  verifyResetCode: (payload: { email: string; code: string }) =>
    apiFetch<{ valid: boolean; message: string }>('/api/auth/verify-reset-code', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetPassword: (payload: { email: string; code: string; newPassword: string; confirmPassword: string }) =>
    apiFetch<{ message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getProfile: () => apiFetch<{ user: UserProfile; authMode: AuthModeInfo }>('/api/auth/me'),

  updateProfile: (payload: Partial<UserProfile>) =>
    apiFetch<{ user: UserProfile }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  geocode: (query: string) =>
    apiFetch<{ results: IndiaPlace[]; provider: string }>(`/api/geocode?q=${encodeURIComponent(query)}`),

  getWeather: (lat: number, lon: number) =>
    apiFetch<CurrentWeatherData>(`/api/weather?lat=${lat}&lon=${lon}`),

  previewJourney: (payload: {
    originLat: number;
    originLon: number;
    originLabel: string;
    destLat: number;
    destLon: number;
    destinationLabel: string;
    travelMode: TravelMode;
    departureIso: string;
  }) =>
    apiFetch<{ route: RouteInfo; assessment: JourneyAssessment }>('/api/journeys/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  simulateDepartures: (payload: {
    originLat: number;
    originLon: number;
    originLabel: string;
    destLat: number;
    destLon: number;
    destinationLabel: string;
    travelMode: TravelMode;
    departureWindows: Array<{ id?: string; isOriginal?: boolean; label: string; departureIso: string }>;
  }) =>
    apiFetch<SimulationResponse>('/api/journeys/simulate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveJourney: (payload: {
    title?: string;
    originLat: number;
    originLon: number;
    originLabel: string;
    destLat: number;
    destLon: number;
    destinationLabel: string;
    travelMode: TravelMode;
    departureIso: string;
  }) =>
    apiFetch<{ journey: SavedJourney; assessment: JourneyAssessment }>('/api/journeys', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listJourneys: () => apiFetch<{ journeys: SavedJourney[] }>('/api/journeys'),

  getJourney: (journeyId: string) =>
    apiFetch<{ journey: SavedJourney; history: any[] }>(`/api/journeys/${encodeURIComponent(journeyId)}`),

  deleteJourney: (journeyId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/journeys/${encodeURIComponent(journeyId)}`, { method: 'DELETE' }),

  reassessJourney: (journeyId: string) =>
    apiFetch<{ route: RouteInfo; assessment: JourneyAssessment }>(
      `/api/journeys/${encodeURIComponent(journeyId)}/assess`,
      { method: 'POST' },
    ),

  toggleMonitoring: (journeyId: string, enabled: boolean, intervalMin = 60) =>
    apiFetch<{ monitoringEnabled: boolean; monitorIntervalMin: number; checkResult: any }>(
      `/api/journeys/${encodeURIComponent(journeyId)}/monitor`,
      { method: 'POST', body: JSON.stringify({ enabled, intervalMin }) },
    ),

  checkMonitoringNow: (journeyId: string) =>
    apiFetch<{ assessment?: JourneyAssessment; alertsCreated: number }>(
      `/api/journeys/${encodeURIComponent(journeyId)}/monitor/check`,
      { method: 'POST' },
    ),

  listAlerts: () => apiFetch<{ alerts: AlertItem[] }>('/api/alerts'),

  markAlertRead: (alertId: string) =>
    apiFetch<{ ok: boolean }>(`/api/alerts/${encodeURIComponent(alertId)}/read`, { method: 'POST' }),

  listHazards: () => apiFetch<{ hazards: HazardReport[] }>('/api/hazards'),

  createHazard: (payload: {
    category: string;
    severity: 'low' | 'moderate' | 'high' | 'critical';
    description: string;
    latitude: number;
    longitude: number;
    locationLabel?: string;
  }) =>
    apiFetch<{ hazard: HazardReport }>('/api/hazards', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteHazard: (hazardId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/hazards/${encodeURIComponent(hazardId)}`, { method: 'DELETE' }),

  askAdvisor: (payload: {
    journeyTitle: string;
    travelMode: TravelMode;
    departureIso: string;
    distanceKm: number;
    durationMin: number;
    assessment: JourneyAssessment;
    simulation?: SimulationResponse | null;
    question?: string;
    locale?: string;
  }) =>
    apiFetch<{ answer: string; model: string; generatedAt: string; locale?: string }>('/api/advisor/explain', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
