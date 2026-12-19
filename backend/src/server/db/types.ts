export type DataStoreKind = 'sqlite' | 'dynamodb';

export class DuplicateEmailError extends Error {
  constructor(message = 'An account with this email already exists.') {
    super(message);
    this.name = 'DuplicateEmailError';
  }
}

export interface DbUser {
  id: string;
  full_name: string;
  email: string;
  password_hash: string;
  phone: string | null;
  privacy_consent: number;
  email_verified: number;
  verification_code_hash: string | null;
  verification_expires_at: string | null;
  reset_code_hash: string | null;
  reset_expires_at: string | null;
  alert_email_enabled: number;
  alert_inapp_enabled: number;
  default_travel_mode: string;
  risk_alert_threshold: number;
  preferred_language?: string;
  token_version?: number;
  created_at: string;
  updated_at: string;
}

export interface DbEmailOtp {
  id: string;
  user_id: string;
  email: string;
  otp_hash: string;
  purpose: 'email_verification' | 'password_reset';
  expires_at: string;
  attempts: number;
  max_attempts: number;
  used_at: string | null;
  invalidated_at: string | null;
  request_ip: string | null;
  created_at: string;
  scope_key?: string;
  sk?: string;
}

export interface DbJourney {
  id: string;
  user_id: string;
  title: string;
  origin_label: string;
  origin_lat: number;
  origin_lon: number;
  destination_label: string;
  destination_lat: number;
  destination_lon: number;
  travel_mode: string;
  departure_iso: string;
  distance_km: number;
  duration_min: number;
  route_geometry_json: string;
  route_provider: string;
  monitoring_enabled: number;
  monitor_interval_min: number;
  last_risk_score: number | null;
  last_risk_category: string | null;
  last_confidence_score: number | null;
  last_assessment_json: string | null;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbAssessmentSummary {
  id: string;
  departure_iso: string;
  risk_score: number | null;
  risk_category: string;
  confidence_score: number;
  assessment_status: string;
  data_status: string;
  created_at: string;
}

export interface DbAlert {
  id: string;
  user_id: string;
  journey_id: string | null;
  alert_type: string;
  journey_title: string;
  triggering_condition: string;
  source_timestamp: string;
  dedupe_key: string;
  is_read: number;
  delivery_channel: string;
  created_at: string;
}

export interface DbHazard {
  id: string;
  user_id: string;
  category: string;
  severity: string;
  description: string;
  latitude: number;
  longitude: number;
  location_label: string;
  reported_at: string;
  expires_at: string;
}

export interface CreateUserInput {
  id: string;
  fullName: string;
  email: string;
  passwordHash: string;
  phone: string | null;
  preferredLanguage: string;
  nowIso: string;
}

export interface UpdateUserProfileInput {
  fullName: string;
  phone: string | null;
  defaultTravelMode: string;
  riskAlertThreshold: number;
  alertEmailEnabled: boolean;
  alertInappEnabled: boolean;
  preferredLanguage: string;
  updatedAtIso: string;
}

export interface IssueOtpInput {
  id: string;
  userId: string;
  email: string;
  otpHash: string;
  purpose: 'email_verification' | 'password_reset';
  expiresAtIso: string;
  maxAttempts: number;
  requestIp: string;
  createdAtIso: string;
}

export interface IncrementAttemptResult {
  lockedOut: boolean;
  attempts: number;
  remaining: number;
}

export interface UnknownResetThrottleResult {
  allowed: boolean;
  reason?: 'cooldown' | 'hourly_cap';
  retryAfterSeconds?: number;
}

export interface CreateJourneyInput {
  id: string;
  userId: string;
  title: string;
  originLabel: string;
  originLat: number;
  originLon: number;
  destinationLabel: string;
  destinationLat: number;
  destinationLon: number;
  travelMode: string;
  departureIso: string;
  distanceKm: number;
  durationMin: number;
  routeGeometryJson: string;
  routeProvider: string;
  lastRiskScore: number | null;
  lastRiskCategory: string | null;
  lastConfidenceScore: number | null;
  lastAssessmentJson: string | null;
  lastCheckedAtIso: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface UpdateJourneyAssessmentInput {
  distanceKm?: number;
  durationMin?: number;
  routeGeometryJson?: string;
  lastRiskScore: number | null;
  lastRiskCategory: string | null;
  lastConfidenceScore: number | null;
  lastAssessmentJson: string;
  lastCheckedAtIso: string;
  updatedAtIso: string;
}

export interface CreateAssessmentInput {
  id: string;
  journeyId: string;
  userId: string;
  departureIso: string;
  riskScore: number | null;
  riskCategory: string;
  confidenceScore: number;
  assessmentStatus: string;
  dataStatus: string;
  assessmentJson: string;
  createdAtIso: string;
}

export interface CreateAlertInput {
  id: string;
  userId: string;
  journeyId: string | null;
  alertType: string;
  journeyTitle: string;
  triggeringCondition: string;
  sourceTimestamp: string;
  dedupeKey: string;
  deliveryChannel: string;
  createdAtIso: string;
}

export interface CreateHazardInput {
  id: string;
  userId: string;
  category: string;
  severity: string;
  description: string;
  latitude: number;
  longitude: number;
  locationLabel: string;
  reportedAtIso: string;
  expiresAtIso: string;
}

export interface UserRepository {
  findById(userId: string): Promise<DbUser | null>;
  findByEmail(email: string): Promise<DbUser | null>;
  createUser(input: CreateUserInput): Promise<DbUser>;
  markEmailVerified(userId: string, updatedAtIso: string): Promise<DbUser | null>;
  updatePasswordAndRevokeSessions(userId: string, passwordHash: string, updatedAtIso: string): Promise<DbUser | null>;
  updateProfile(userId: string, input: UpdateUserProfileInput): Promise<DbUser | null>;
  deleteUser(userId: string): Promise<boolean>;
}

export interface OtpRepository {
  issueOtp(input: IssueOtpInput): Promise<DbEmailOtp>;
  getLatestOtp(userId: string, email: string, purpose: 'email_verification' | 'password_reset'): Promise<DbEmailOtp | null>;
  countRecentOtps(email: string, purpose: 'email_verification' | 'password_reset', sinceIso: string): Promise<number>;
  invalidateOtp(otp: DbEmailOtp, invalidatedAtIso: string): Promise<void>;
  invalidateOtherUnusedOtps(
    userId: string,
    email: string,
    purpose: 'email_verification' | 'password_reset',
    excludeOtpId: string,
    invalidatedAtIso: string,
  ): Promise<void>;
  incrementAttempts(otp: DbEmailOtp): Promise<IncrementAttemptResult>;
  consumeOtp(otp: DbEmailOtp, nowIso: string): Promise<boolean>;
  recordAndCheckUnknownReset(
    email: string,
    nowMs: number,
    cooldownMs: number,
    hourlyCap: number,
  ): Promise<UnknownResetThrottleResult>;
}

export interface JourneyRepository {
  create(input: CreateJourneyInput): Promise<DbJourney>;
  listByUser(userId: string): Promise<DbJourney[]>;
  getByIdForUser(userId: string, journeyId: string): Promise<DbJourney | null>;
  deleteForUser(userId: string, journeyId: string): Promise<boolean>;
  updateAssessmentForUser(userId: string, journeyId: string, input: UpdateJourneyAssessmentInput): Promise<void>;
  updateMonitoringForUser(
    userId: string,
    journeyId: string,
    enabled: boolean,
    intervalMin: number,
    updatedAtIso: string,
  ): Promise<DbJourney | null>;
  updateMonitorCheckOnly(userId: string, journeyId: string, nowIso: string): Promise<void>;
  listActiveMonitored(nowIso: string): Promise<DbJourney[]>;
}

export interface AssessmentRepository {
  create(input: CreateAssessmentInput): Promise<void>;
  listByJourneyForUser(userId: string, journeyId: string, limit?: number): Promise<DbAssessmentSummary[]>;
}

export interface AlertRepository {
  createDeduplicated(input: CreateAlertInput): Promise<{ id: string; createdAt: string } | null>;
  listByUser(userId: string, limit?: number): Promise<DbAlert[]>;
  listByJourneyForUser(userId: string, journeyId: string): Promise<DbAlert[]>;
  markReadForUser(userId: string, alertId: string): Promise<boolean>;
}

export interface HazardRepository {
  create(input: CreateHazardInput): Promise<DbHazard>;
  listActive(nowIso: string, limit?: number): Promise<DbHazard[]>;
  deleteForUser(userId: string, hazardId: string): Promise<boolean>;
}

export interface DataStore {
  readonly kind: DataStoreKind;
  users: UserRepository;
  otps: OtpRepository;
  journeys: JourneyRepository;
  assessments: AssessmentRepository;
  alerts: AlertRepository;
  hazards: HazardRepository;
}

export function sanitizePublicUser(u: DbUser) {
  return {
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    phone: u.phone,
    emailVerified: Boolean(u.email_verified),
    alertEmailEnabled: Boolean(u.alert_email_enabled),
    alertInappEnabled: Boolean(u.alert_inapp_enabled),
    defaultTravelMode: u.default_travel_mode,
    riskAlertThreshold: u.risk_alert_threshold,
    preferredLanguage: u.preferred_language || 'en',
    createdAt: u.created_at,
  };
}
