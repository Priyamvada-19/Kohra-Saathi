import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DuplicateEmailError,
  type AlertRepository,
  type AssessmentRepository,
  type CreateAlertInput,
  type CreateAssessmentInput,
  type CreateHazardInput,
  type CreateJourneyInput,
  type CreateUserInput,
  type DataStore,
  type DbAlert,
  type DbAssessmentSummary,
  type DbEmailOtp,
  type DbHazard,
  type DbJourney,
  type DbUser,
  type HazardRepository,
  type IncrementAttemptResult,
  type IssueOtpInput,
  type JourneyRepository,
  type OtpRepository,
  type UnknownResetThrottleResult,
  type UpdateJourneyAssessmentInput,
  type UpdateUserProfileInput,
  type UserRepository,
} from './types.ts';

let defaultSqliteInstance: DatabaseSync | null = null;

export function initializeSqliteDatabase(dbPath?: string): DatabaseSync {
  const targetPath = dbPath || path.join(path.resolve(process.cwd(), 'data'), 'kohra_saathi.sqlite');
  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const database = new DatabaseSync(targetPath);
  if (targetPath !== ':memory:') {
    database.exec('PRAGMA journal_mode = WAL;');
  }
  database.exec('PRAGMA foreign_keys = ON;');

  database.exec(`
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

    CREATE TABLE IF NOT EXISTS reset_throttle_events (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_reset_throttle_email ON reset_throttle_events(email, created_at);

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
  const userCols = database.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'preferred_language')) {
    database.exec("ALTER TABLE users ADD COLUMN preferred_language TEXT NOT NULL DEFAULT 'en';");
  }
  if (!userCols.some((c) => c.name === 'token_version')) {
    database.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1;');
  }

  return database;
}

export function getDefaultSqliteDatabase(): DatabaseSync {
  if (!defaultSqliteInstance) {
    defaultSqliteInstance = initializeSqliteDatabase();
  }
  return defaultSqliteInstance;
}

function runSqliteTransaction<T>(database: DatabaseSync, fn: () => T): T {
  database.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    database.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      database.exec('ROLLBACK;');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function createSqliteDataStore(database: DatabaseSync = getDefaultSqliteDatabase()): DataStore {
  const users: UserRepository = {
    async findById(userId) {
      const row = database.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbUser | undefined;
      return row ?? null;
    },

    async findByEmail(email) {
      const normalized = email.trim().toLowerCase();
      const row = database.prepare('SELECT * FROM users WHERE email = ?').get(normalized) as DbUser | undefined;
      return row ?? null;
    },

    async createUser(input: CreateUserInput) {
      const normalized = input.email.trim().toLowerCase();
      try {
        database
          .prepare(
            `INSERT INTO users (id, full_name, email, password_hash, phone, privacy_consent, email_verified, preferred_language, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
          )
          .run(
            input.id,
            input.fullName,
            normalized,
            input.passwordHash,
            input.phone,
            input.preferredLanguage,
            input.nowIso,
            input.nowIso,
          );
      } catch (err) {
        const msg = (err as Error)?.message || '';
        if (/UNIQUE constraint failed: users\.email/i.test(msg)) {
          throw new DuplicateEmailError();
        }
        throw err;
      }
      const created = database.prepare('SELECT * FROM users WHERE id = ?').get(input.id) as unknown as DbUser;
      return created;
    },

    async markEmailVerified(userId, updatedAtIso) {
      database
        .prepare(
          'UPDATE users SET email_verified = 1, verification_code_hash = NULL, verification_expires_at = NULL, updated_at = ? WHERE id = ?',
        )
        .run(updatedAtIso, userId);
      const updated = database.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbUser | undefined;
      return updated ?? null;
    },

    async updatePasswordAndRevokeSessions(userId, passwordHash, updatedAtIso) {
      database
        .prepare(
          `UPDATE users
           SET password_hash = ?, reset_code_hash = NULL, reset_expires_at = NULL, token_version = COALESCE(token_version, 1) + 1, updated_at = ?
           WHERE id = ?`,
        )
        .run(passwordHash, updatedAtIso, userId);
      const updated = database.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbUser | undefined;
      return updated ?? null;
    },

    async updateProfile(userId, input: UpdateUserProfileInput) {
      database
        .prepare(
          `UPDATE users
           SET full_name = ?, phone = ?, default_travel_mode = ?, risk_alert_threshold = ?, alert_email_enabled = ?, alert_inapp_enabled = ?, preferred_language = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.fullName,
          input.phone,
          input.defaultTravelMode,
          input.riskAlertThreshold,
          input.alertEmailEnabled ? 1 : 0,
          input.alertInappEnabled ? 1 : 0,
          input.preferredLanguage,
          input.updatedAtIso,
          userId,
        );
      const updated = database.prepare('SELECT * FROM users WHERE id = ?').get(userId) as DbUser | undefined;
      return updated ?? null;
    },

    async deleteUser(userId) {
      const info = database.prepare('DELETE FROM users WHERE id = ?').run(userId);
      return Number(info.changes || 0) > 0;
    },
  };

  const otps: OtpRepository = {
    async issueOtp(input: IssueOtpInput) {
      const normalizedEmail = input.email.trim().toLowerCase();
      return runSqliteTransaction(database, () => {
        database
          .prepare(
            `UPDATE email_otps
             SET invalidated_at = ?
             WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL`,
          )
          .run(input.createdAtIso, input.userId, input.purpose);

        database
          .prepare(
            `INSERT INTO email_otps (id, user_id, email, otp_hash, purpose, expires_at, attempts, max_attempts, used_at, invalidated_at, request_ip, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?)`,
          )
          .run(
            input.id,
            input.userId,
            normalizedEmail,
            input.otpHash,
            input.purpose,
            input.expiresAtIso,
            input.maxAttempts,
            input.requestIp,
            input.createdAtIso,
          );

        return database.prepare('SELECT * FROM email_otps WHERE id = ?').get(input.id) as unknown as DbEmailOtp;
      });
    },

    async getLatestOtp(userId, _email, purpose) {
      const row = database
        .prepare(
          `SELECT * FROM email_otps
           WHERE user_id = ? AND purpose = ?
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(userId, purpose) as DbEmailOtp | undefined;
      return row ?? null;
    },

    async countRecentOtps(email, purpose, sinceIso) {
      const normalized = email.trim().toLowerCase();
      const row = database
        .prepare('SELECT COUNT(*) AS cnt FROM email_otps WHERE email = ? AND purpose = ? AND created_at >= ?')
        .get(normalized, purpose, sinceIso) as { cnt: number } | undefined;
      return Number(row?.cnt || 0);
    },

    async invalidateOtp(otp, invalidatedAtIso) {
      database
        .prepare('UPDATE email_otps SET invalidated_at = ? WHERE id = ? AND used_at IS NULL')
        .run(invalidatedAtIso, otp.id);
    },

    async invalidateOtherUnusedOtps(userId, _email, purpose, excludeOtpId, invalidatedAtIso) {
      database
        .prepare(
          `UPDATE email_otps
           SET invalidated_at = ?
           WHERE user_id = ? AND purpose = ? AND id != ? AND used_at IS NULL AND invalidated_at IS NULL`,
        )
        .run(invalidatedAtIso, userId, purpose, excludeOtpId);
    },

    async incrementAttempts(otp): Promise<IncrementAttemptResult> {
      const info = database
        .prepare(
          `UPDATE email_otps
           SET attempts = attempts + 1
           WHERE id = ? AND attempts < max_attempts AND used_at IS NULL AND invalidated_at IS NULL`,
        )
        .run(otp.id);

      const latest = database
        .prepare('SELECT attempts, max_attempts FROM email_otps WHERE id = ?')
        .get(otp.id) as { attempts: number; max_attempts: number } | undefined;

      const attempts = Number(latest?.attempts ?? otp.max_attempts);
      const maxAttempts = Number(latest?.max_attempts ?? otp.max_attempts);
      const remaining = Math.max(0, maxAttempts - attempts);
      if (Number(info.changes || 0) === 0 && attempts >= maxAttempts) {
        return { lockedOut: true, attempts, remaining: 0 };
      }
      return { lockedOut: remaining === 0, attempts, remaining };
    },

    async consumeOtp(otp, nowIso) {
      const info = database
        .prepare(
          `UPDATE email_otps
           SET used_at = ?
           WHERE id = ? AND used_at IS NULL AND invalidated_at IS NULL AND attempts < max_attempts AND expires_at > ?`,
        )
        .run(nowIso, otp.id, nowIso);
      return Number(info.changes || 0) === 1;
    },

    async recordAndCheckUnknownReset(email, nowMs, cooldownMs, hourlyCap): Promise<UnknownResetThrottleResult> {
      const normalized = email.trim().toLowerCase();
      const sinceIso = new Date(nowMs - 60 * 60 * 1000).toISOString();
      const nowIso = new Date(nowMs).toISOString();

      return runSqliteTransaction(database, () => {
        const rows = database
          .prepare('SELECT created_at FROM reset_throttle_events WHERE email = ? AND created_at >= ? ORDER BY created_at ASC')
          .all(normalized, sinceIso) as Array<{ created_at: string }>;

        const lastRow = rows[rows.length - 1];
        if (lastRow) {
          const elapsed = nowMs - new Date(lastRow.created_at).getTime();
          if (elapsed < cooldownMs) {
            return {
              allowed: false,
              reason: 'cooldown',
              retryAfterSeconds: Math.ceil((cooldownMs - elapsed) / 1000),
            };
          }
        }
        if (rows.length >= hourlyCap) {
          return {
            allowed: false,
            reason: 'hourly_cap',
          };
        }

        database
          .prepare('INSERT INTO reset_throttle_events (id, email, created_at) VALUES (?, ?, ?)')
          .run(crypto.randomUUID(), normalized, nowIso);

        return { allowed: true };
      });
    },
  };

  const journeys: JourneyRepository = {
    async create(input: CreateJourneyInput) {
      database
        .prepare(
          `INSERT INTO journeys (
            id, user_id, title, origin_label, origin_lat, origin_lon,
            destination_label, destination_lat, destination_lon, travel_mode,
            departure_iso, distance_km, duration_min, route_geometry_json, route_provider,
            monitoring_enabled, monitor_interval_min, last_risk_score, last_risk_category,
            last_confidence_score, last_assessment_json, last_checked_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 60, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.userId,
          input.title,
          input.originLabel,
          input.originLat,
          input.originLon,
          input.destinationLabel,
          input.destinationLat,
          input.destinationLon,
          input.travelMode,
          input.departureIso,
          input.distanceKm,
          input.durationMin,
          input.routeGeometryJson,
          input.routeProvider,
          input.lastRiskScore,
          input.lastRiskCategory,
          input.lastConfidenceScore,
          input.lastAssessmentJson,
          input.lastCheckedAtIso,
          input.createdAtIso,
          input.updatedAtIso,
        );

      return database.prepare('SELECT * FROM journeys WHERE id = ? AND user_id = ?').get(input.id, input.userId) as unknown as DbJourney;
    },

    async listByUser(userId) {
      return database
        .prepare('SELECT * FROM journeys WHERE user_id = ? ORDER BY created_at DESC')
        .all(userId) as unknown as DbJourney[];
    },

    async getByIdForUser(userId, journeyId) {
      const row = database
        .prepare('SELECT * FROM journeys WHERE id = ? AND user_id = ?')
        .get(journeyId, userId) as DbJourney | undefined;
      return row ?? null;
    },

    async deleteForUser(userId, journeyId) {
      const info = database.prepare('DELETE FROM journeys WHERE id = ? AND user_id = ?').run(journeyId, userId);
      return Number(info.changes || 0) > 0;
    },

    async updateAssessmentForUser(userId, journeyId, input: UpdateJourneyAssessmentInput) {
      if (
        input.distanceKm !== undefined &&
        input.durationMin !== undefined &&
        input.routeGeometryJson !== undefined
      ) {
        database
          .prepare(
            `UPDATE journeys
             SET distance_km = ?, duration_min = ?, route_geometry_json = ?, last_risk_score = ?, last_risk_category = ?, last_confidence_score = ?, last_assessment_json = ?, last_checked_at = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`,
          )
          .run(
            input.distanceKm,
            input.durationMin,
            input.routeGeometryJson,
            input.lastRiskScore,
            input.lastRiskCategory,
            input.lastConfidenceScore,
            input.lastAssessmentJson,
            input.lastCheckedAtIso,
            input.updatedAtIso,
            journeyId,
            userId,
          );
      } else {
        database
          .prepare(
            `UPDATE journeys
             SET last_risk_score = ?, last_risk_category = ?, last_confidence_score = ?, last_assessment_json = ?, last_checked_at = ?, updated_at = ?
             WHERE id = ? AND user_id = ?`,
          )
          .run(
            input.lastRiskScore,
            input.lastRiskCategory,
            input.lastConfidenceScore,
            input.lastAssessmentJson,
            input.lastCheckedAtIso,
            input.updatedAtIso,
            journeyId,
            userId,
          );
      }
    },

    async updateMonitoringForUser(userId, journeyId, enabled, intervalMin, updatedAtIso) {
      const info = database
        .prepare('UPDATE journeys SET monitoring_enabled = ?, monitor_interval_min = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(enabled ? 1 : 0, intervalMin, updatedAtIso, journeyId, userId);
      if (Number(info.changes || 0) === 0) return null;
      const updated = database.prepare('SELECT * FROM journeys WHERE id = ? AND user_id = ?').get(journeyId, userId) as DbJourney | undefined;
      return updated ?? null;
    },

    async updateMonitorCheckOnly(userId, journeyId, nowIso) {
      database
        .prepare('UPDATE journeys SET last_checked_at = ?, updated_at = ? WHERE id = ? AND user_id = ?')
        .run(nowIso, nowIso, journeyId, userId);
    },

    async listActiveMonitored(nowIso) {
      return database
        .prepare('SELECT * FROM journeys WHERE monitoring_enabled = 1 AND departure_iso > ?')
        .all(nowIso) as unknown as DbJourney[];
    },
  };

  const assessments: AssessmentRepository = {
    async create(input: CreateAssessmentInput) {
      database
        .prepare(
          `INSERT INTO assessments (id, journey_id, user_id, departure_iso, risk_score, risk_category, confidence_score, assessment_status, data_status, assessment_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.journeyId,
          input.userId,
          input.departureIso,
          input.riskScore,
          input.riskCategory,
          input.confidenceScore,
          input.assessmentStatus,
          input.dataStatus,
          input.assessmentJson,
          input.createdAtIso,
        );
    },

    async listByJourneyForUser(userId, journeyId, limit = 20) {
      return database
        .prepare(
          'SELECT id, departure_iso, risk_score, risk_category, confidence_score, assessment_status, data_status, created_at FROM assessments WHERE journey_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?',
        )
        .all(journeyId, userId, limit) as unknown as DbAssessmentSummary[];
    },
  };

  const alerts: AlertRepository = {
    async createDeduplicated(input: CreateAlertInput) {
      return runSqliteTransaction(database, () => {
        const existing = database
          .prepare('SELECT id FROM alerts WHERE user_id = ? AND dedupe_key = ?')
          .get(input.userId, input.dedupeKey);
        if (existing) {
          return null;
        }
        database
          .prepare(
            `INSERT INTO alerts (id, user_id, journey_id, alert_type, journey_title, triggering_condition, source_timestamp, dedupe_key, is_read, delivery_channel, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          )
          .run(
            input.id,
            input.userId,
            input.journeyId,
            input.alertType,
            input.journeyTitle,
            input.triggeringCondition,
            input.sourceTimestamp,
            input.dedupeKey,
            input.deliveryChannel,
            input.createdAtIso,
          );
        return { id: input.id, createdAt: input.createdAtIso };
      });
    },

    async listByUser(userId, limit = 50) {
      return database
        .prepare('SELECT * FROM alerts WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(userId, limit) as unknown as DbAlert[];
    },

    async listByJourneyForUser(userId, journeyId) {
      return database
        .prepare('SELECT * FROM alerts WHERE journey_id = ? AND user_id = ? ORDER BY created_at DESC')
        .all(journeyId, userId) as unknown as DbAlert[];
    },

    async markReadForUser(userId, alertId) {
      const info = database
        .prepare('UPDATE alerts SET is_read = 1 WHERE id = ? AND user_id = ?')
        .run(alertId, userId);
      return Number(info.changes || 0) > 0;
    },
  };

  const hazards: HazardRepository = {
    async create(input: CreateHazardInput) {
      database
        .prepare(
          `INSERT INTO hazards (id, user_id, category, severity, description, latitude, longitude, location_label, reported_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.userId,
          input.category,
          input.severity,
          input.description,
          input.latitude,
          input.longitude,
          input.locationLabel,
          input.reportedAtIso,
          input.expiresAtIso,
        );
      return {
        id: input.id,
        user_id: input.userId,
        category: input.category,
        severity: input.severity,
        description: input.description,
        latitude: input.latitude,
        longitude: input.longitude,
        location_label: input.locationLabel,
        reported_at: input.reportedAtIso,
        expires_at: input.expiresAtIso,
      };
    },

    async listActive(nowIso, limit = 100) {
      return database
        .prepare(
          'SELECT id, user_id, category, severity, description, latitude, longitude, location_label, reported_at, expires_at FROM hazards WHERE expires_at > ? ORDER BY reported_at DESC LIMIT ?',
        )
        .all(nowIso, limit) as unknown as DbHazard[];
    },

    async deleteForUser(userId, hazardId) {
      const info = database.prepare('DELETE FROM hazards WHERE id = ? AND user_id = ?').run(hazardId, userId);
      return Number(info.changes || 0) > 0;
    },
  };

  return {
    kind: 'sqlite',
    users,
    otps,
    journeys,
    assessments,
    alerts,
    hazards,
  };
}
