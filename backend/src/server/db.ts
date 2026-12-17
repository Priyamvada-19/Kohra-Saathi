import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'kohra_saathi.sqlite');
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    phone TEXT,
    privacy_consent INTEGER NOT NULL DEFAULT 1,
    email_verified INTEGER NOT NULL DEFAULT 0,
    verification_code_hash TEXT,
    verification_expires_at TEXT,
    reset_code_hash TEXT,
    reset_expires_at TEXT,
    alert_email_enabled INTEGER NOT NULL DEFAULT 1,
    alert_inapp_enabled INTEGER NOT NULL DEFAULT 1,
    default_travel_mode TEXT NOT NULL DEFAULT 'car',
    risk_alert_threshold INTEGER NOT NULL DEFAULT 45,
    preferred_language TEXT NOT NULL DEFAULT 'en',
    token_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_otps (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    otp_hash TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'email_verification',
    expires_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    used_at TEXT,
    invalidated_at TEXT,
    request_ip TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_email_otps_lookup ON email_otps(email, purpose, created_at);

  CREATE TABLE IF NOT EXISTS journeys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    origin_label TEXT NOT NULL,
    origin_lat REAL NOT NULL,
    origin_lon REAL NOT NULL,
    destination_label TEXT NOT NULL,
    destination_lat REAL NOT NULL,
    destination_lon REAL NOT NULL,
    travel_mode TEXT NOT NULL,
    departure_iso TEXT NOT NULL,
    distance_km REAL NOT NULL,
    duration_min REAL NOT NULL,
    route_geometry_json TEXT NOT NULL,
    route_provider TEXT NOT NULL,
    monitoring_enabled INTEGER NOT NULL DEFAULT 0,
    monitor_interval_min INTEGER NOT NULL DEFAULT 60,
    last_risk_score REAL,
    last_risk_category TEXT,
    last_confidence_score REAL,
    last_assessment_json TEXT,
    last_checked_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS assessments (
    id TEXT PRIMARY KEY,
    journey_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    departure_iso TEXT NOT NULL,
    risk_score REAL,
    risk_category TEXT NOT NULL,
    confidence_score REAL NOT NULL,
    assessment_status TEXT NOT NULL,
    data_status TEXT NOT NULL,
    assessment_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (journey_id) REFERENCES journeys(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    journey_id TEXT,
    alert_type TEXT NOT NULL,
    journey_title TEXT NOT NULL,
    triggering_condition TEXT NOT NULL,
    source_timestamp TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    delivery_channel TEXT NOT NULL DEFAULT 'in_app',
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_alerts_user_dedupe ON alerts(user_id, dedupe_key);

  CREATE TABLE IF NOT EXISTS hazards (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    category TEXT NOT NULL,
    severity TEXT NOT NULL,
    description TEXT NOT NULL,
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    location_label TEXT NOT NULL,
    reported_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

// Safe additive migration for existing SQLite databases created prior to Phase 4
const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
if (!userCols.some((c) => c.name === 'preferred_language')) {
  db.exec("ALTER TABLE users ADD COLUMN preferred_language TEXT NOT NULL DEFAULT 'en';");
}
if (!userCols.some((c) => c.name === 'token_version')) {
  db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;');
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
