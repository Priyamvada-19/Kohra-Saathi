import crypto from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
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

export interface DynamoTableNames {
  usersTable: string;
  emailLookupTable: string;
  otpsTable: string;
  journeysTable: string;
  assessmentsTable: string;
  alertsTable: string;
  hazardsTable: string;
}

export const DYNAMO_INDEXES = {
  usersEmailIndex: 'EmailIndex',
  journeysMonitoredIndex: 'MonitoredJourneysIndex',
  hazardsUserIndex: 'UserHazardsIndex',
} as const;

export type DynamoDocExecutor = Pick<DynamoDBDocumentClient, 'send'>;

function isConditionalFailure(err: any): boolean {
  if (!err) return false;
  if (err.name === 'ConditionalCheckFailedException') return true;
  if (err.name === 'TransactionCanceledException' && Array.isArray(err.CancellationReasons)) {
    return err.CancellationReasons.some((r: any) => r?.Code === 'ConditionalCheckFailed');
  }
  return false;
}

async function queryAllPages<T = Record<string, any>>(
  client: DynamoDocExecutor,
  input: Omit<QueryCommandInput, 'ExclusiveStartKey'>,
  maxItems?: number,
): Promise<T[]> {
  const items: T[] = [];
  let lastKey: Record<string, any> | undefined;

  do {
    const remaining = maxItems !== undefined ? Math.max(1, maxItems - items.length) : undefined;
    const commandInput: QueryCommandInput = {
      ...input,
      ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
      // Only cap page size when there is no FilterExpression; filtered queries may need full pages
      ...(remaining !== undefined && !input.FilterExpression && !input.Limit ? { Limit: remaining } : {}),
    };
    const resp = (await client.send(new QueryCommand(commandInput))) as {
      Items?: T[];
      LastEvaluatedKey?: Record<string, any>;
    };
    if (Array.isArray(resp.Items) && resp.Items.length > 0) {
      items.push(...resp.Items);
    }
    lastKey = resp.LastEvaluatedKey;
    if (maxItems !== undefined && items.length >= maxItems) {
      break;
    }
  } while (lastKey);

  return maxItems !== undefined ? items.slice(0, maxItems) : items;
}

function mapDynamoItemToDbUser(item: Record<string, any>): DbUser {
  return {
    id: String(item.userId),
    full_name: String(item.fullName || ''),
    email: String(item.email || ''),
    password_hash: String(item.passwordHash || ''),
    phone: item.phone ?? null,
    privacy_consent: item.privacyConsent === false ? 0 : 1,
    email_verified: item.emailVerified ? 1 : 0,
    verification_code_hash: null,
    verification_expires_at: null,
    reset_code_hash: null,
    reset_expires_at: null,
    alert_email_enabled: item.alertEmailEnabled === false ? 0 : 1,
    alert_inapp_enabled: item.alertInappEnabled === false ? 0 : 1,
    default_travel_mode: String(item.defaultTravelMode || 'car'),
    risk_alert_threshold: Number(item.riskAlertThreshold ?? 45),
    preferred_language: String(item.preferredLanguage || 'en'),
    token_version: Number(item.tokenVersion ?? 1),
    created_at: String(item.createdAt),
    updated_at: String(item.updatedAt),
  };
}

function mapDynamoItemToDbOtp(item: Record<string, any>): DbEmailOtp {
  return {
    id: String(item.id),
    user_id: String(item.userId),
    email: String(item.email),
    otp_hash: String(item.otpHash),
    purpose: item.purpose === 'password_reset' ? 'password_reset' : 'email_verification',
    expires_at: String(item.expiresAt),
    attempts: Number(item.attempts ?? 0),
    max_attempts: Number(item.maxAttempts ?? 5),
    used_at: item.usedAt ?? null,
    invalidated_at: item.invalidatedAt ?? null,
    request_ip: item.requestIp ?? null,
    created_at: String(item.createdAt),
    scope_key: String(item.scopeKey),
    sk: String(item.sk),
  };
}

function mapDynamoItemToDbJourney(item: Record<string, any>): DbJourney {
  return {
    id: String(item.journeyId),
    user_id: String(item.userId),
    title: String(item.title),
    origin_label: String(item.originLabel),
    origin_lat: Number(item.originLat),
    origin_lon: Number(item.originLon),
    destination_label: String(item.destinationLabel),
    destination_lat: Number(item.destinationLat),
    destination_lon: Number(item.destinationLon),
    travel_mode: String(item.travelMode),
    departure_iso: String(item.departureIso),
    distance_km: Number(item.distanceKm),
    duration_min: Number(item.durationMin),
    route_geometry_json: String(item.routeGeometryJson || '[]'),
    route_provider: String(item.routeProvider || ''),
    monitoring_enabled: item.monitoringEnabled ? 1 : 0,
    monitor_interval_min: Number(item.monitorIntervalMin ?? 60),
    last_risk_score: item.lastRiskScore ?? null,
    last_risk_category: item.lastRiskCategory ?? null,
    last_confidence_score: item.lastConfidenceScore ?? null,
    last_assessment_json: item.lastAssessmentJson ?? null,
    last_checked_at: item.lastCheckedAt ?? null,
    created_at: String(item.createdAt),
    updated_at: String(item.updatedAt),
  };
}

function mapDynamoItemToDbAlert(item: Record<string, any>): DbAlert {
  return {
    id: String(item.id),
    user_id: String(item.userId),
    journey_id: item.journeyId ?? null,
    alert_type: String(item.alertType),
    journey_title: String(item.journeyTitle),
    triggering_condition: String(item.triggeringCondition),
    source_timestamp: String(item.sourceTimestamp),
    dedupe_key: String(item.dedupeKey),
    is_read: item.isRead ? 1 : 0,
    delivery_channel: String(item.deliveryChannel || 'in_app'),
    created_at: String(item.createdAt),
  };
}

function mapDynamoItemToDbHazard(item: Record<string, any>): DbHazard {
  return {
    id: String(item.id),
    user_id: String(item.userId),
    category: String(item.category),
    severity: String(item.severity),
    description: String(item.description),
    latitude: Number(item.latitude),
    longitude: Number(item.longitude),
    location_label: String(item.locationLabel),
    reported_at: String(item.reportedAt),
    expires_at: String(item.expiresAt),
  };
}

export function createDynamoClient(region: string = process.env.AWS_REGION || 'ap-south-1'): DynamoDBDocumentClient {
  const lowLevel = new DynamoDBClient({ region });
  return DynamoDBDocumentClient.from(lowLevel, {
    marshallOptions: { removeUndefinedValues: true },
  });
}

export function createDynamoDataStore(
  tables: DynamoTableNames,
  client: DynamoDocExecutor = createDynamoClient(),
): DataStore {
  const users: UserRepository = {
    async findById(userId) {
      const resp = (await client.send(
        new GetCommand({
          TableName: tables.usersTable,
          Key: { userId },
        }),
      )) as { Item?: Record<string, any> };
      return resp.Item ? mapDynamoItemToDbUser(resp.Item) : null;
    },

    async findByEmail(email) {
      const normalized = email.trim().toLowerCase();
      const items = await queryAllPages(
        client,
        {
          TableName: tables.usersTable,
          IndexName: DYNAMO_INDEXES.usersEmailIndex,
          KeyConditionExpression: 'email = :email',
          ExpressionAttributeValues: { ':email': normalized },
          Limit: 1,
        },
        1,
      );
      return items[0] ? mapDynamoItemToDbUser(items[0]) : null;
    },

    async createUser(input: CreateUserInput) {
      const normalized = input.email.trim().toLowerCase();
      const userItem = {
        userId: input.id,
        fullName: input.fullName,
        email: normalized,
        passwordHash: input.passwordHash,
        phone: input.phone,
        privacyConsent: true,
        emailVerified: false,
        alertEmailEnabled: true,
        alertInappEnabled: true,
        defaultTravelMode: 'car',
        riskAlertThreshold: 45,
        preferredLanguage: input.preferredLanguage,
        tokenVersion: 1,
        createdAt: input.nowIso,
        updatedAt: input.nowIso,
      };

      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: tables.emailLookupTable,
                  Item: {
                    email: normalized,
                    userId: input.id,
                    createdAt: input.nowIso,
                  },
                  ConditionExpression: 'attribute_not_exists(email)',
                },
              },
              {
                Put: {
                  TableName: tables.usersTable,
                  Item: userItem,
                  ConditionExpression: 'attribute_not_exists(userId)',
                },
              },
            ],
          }),
        );
      } catch (err: any) {
        if (
          err?.name === 'TransactionCanceledException' &&
          Array.isArray(err?.CancellationReasons) &&
          err.CancellationReasons[0]?.Code === 'ConditionalCheckFailed'
        ) {
          throw new DuplicateEmailError();
        }
        if (isConditionalFailure(err)) {
          throw new DuplicateEmailError();
        }
        throw err;
      }

      return mapDynamoItemToDbUser(userItem);
    },

    async markEmailVerified(userId, updatedAtIso) {
      try {
        const resp = (await client.send(
          new UpdateCommand({
            TableName: tables.usersTable,
            Key: { userId },
            UpdateExpression: 'SET emailVerified = :verified, updatedAt = :updatedAt',
            ConditionExpression: 'attribute_exists(userId)',
            ExpressionAttributeValues: {
              ':verified': true,
              ':updatedAt': updatedAtIso,
            },
            ReturnValues: 'ALL_NEW',
          }),
        )) as { Attributes?: Record<string, any> };
        return resp.Attributes ? mapDynamoItemToDbUser(resp.Attributes) : null;
      } catch (err) {
        if (isConditionalFailure(err)) return null;
        throw err;
      }
    },

    async updatePasswordAndRevokeSessions(userId, passwordHash, updatedAtIso) {
      try {
        const resp = (await client.send(
          new UpdateCommand({
            TableName: tables.usersTable,
            Key: { userId },
            UpdateExpression:
              'SET passwordHash = :pwHash, updatedAt = :updatedAt ADD tokenVersion :one',
            ConditionExpression: 'attribute_exists(userId)',
            ExpressionAttributeValues: {
              ':pwHash': passwordHash,
              ':updatedAt': updatedAtIso,
              ':one': 1,
            },
            ReturnValues: 'ALL_NEW',
          }),
        )) as { Attributes?: Record<string, any> };
        return resp.Attributes ? mapDynamoItemToDbUser(resp.Attributes) : null;
      } catch (err) {
        if (isConditionalFailure(err)) return null;
        throw err;
      }
    },

    async updateProfile(userId, input: UpdateUserProfileInput) {
      try {
        const resp = (await client.send(
          new UpdateCommand({
            TableName: tables.usersTable,
            Key: { userId },
            UpdateExpression:
              'SET fullName = :fullName, phone = :phone, defaultTravelMode = :mode, riskAlertThreshold = :threshold, alertEmailEnabled = :alertEmail, alertInappEnabled = :alertInapp, preferredLanguage = :lang, updatedAt = :updatedAt',
            ConditionExpression: 'attribute_exists(userId)',
            ExpressionAttributeValues: {
              ':fullName': input.fullName,
              ':phone': input.phone,
              ':mode': input.defaultTravelMode,
              ':threshold': input.riskAlertThreshold,
              ':alertEmail': input.alertEmailEnabled,
              ':alertInapp': input.alertInappEnabled,
              ':lang': input.preferredLanguage,
              ':updatedAt': input.updatedAtIso,
            },
            ReturnValues: 'ALL_NEW',
          }),
        )) as { Attributes?: Record<string, any> };
        return resp.Attributes ? mapDynamoItemToDbUser(resp.Attributes) : null;
      } catch (err) {
        if (isConditionalFailure(err)) return null;
        throw err;
      }
    },

    async deleteUser(userId) {
      const existing = await users.findById(userId);
      if (!existing) return false;
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Delete: {
                  TableName: tables.usersTable,
                  Key: { userId },
                  ConditionExpression: 'attribute_exists(userId)',
                },
              },
              {
                Delete: {
                  TableName: tables.emailLookupTable,
                  Key: { email: existing.email.toLowerCase() },
                },
              },
            ],
          }),
        );
        return true;
      } catch (err) {
        if (isConditionalFailure(err)) return false;
        throw err;
      }
    },
  };

  const otpScopeKey = (email: string, purpose: string) => `${email.trim().toLowerCase()}#${purpose}`;

  const otps: OtpRepository = {
    async issueOtp(input: IssueOtpInput) {
      const normalizedEmail = input.email.trim().toLowerCase();
      const scopeKey = otpScopeKey(normalizedEmail, input.purpose);
      const sk = `${input.createdAtIso}#${input.id}`;
      const ttlEpoch = Math.floor(new Date(input.createdAtIso).getTime() / 1000) + 7 * 24 * 3600;

      // Find any currently active unused, non-invalidated OTPs for this scopeKey
      const priorActive = await queryAllPages(client, {
        TableName: tables.otpsTable,
        KeyConditionExpression: 'scopeKey = :skKey',
        FilterExpression: 'attribute_not_exists(usedAt) AND attribute_not_exists(invalidatedAt)',
        ExpressionAttributeValues: { ':skKey': scopeKey },
      });

      const newItem = {
        scopeKey,
        sk,
        id: input.id,
        userId: input.userId,
        email: normalizedEmail,
        otpHash: input.otpHash,
        purpose: input.purpose,
        expiresAt: input.expiresAtIso,
        attempts: 0,
        maxAttempts: input.maxAttempts,
        requestIp: input.requestIp,
        createdAt: input.createdAtIso,
        ttlEpoch,
      };

      // Invalidate excess prior items if > 99 (unlikely edge case) so transaction stays <= 100 operations
      const overflow = priorActive.slice(90);
      for (const old of overflow) {
        try {
          await client.send(
            new UpdateCommand({
              TableName: tables.otpsTable,
              Key: { scopeKey: old.scopeKey, sk: old.sk },
              UpdateExpression: 'SET invalidatedAt = :now',
              ConditionExpression: 'attribute_not_exists(usedAt) AND attribute_not_exists(invalidatedAt)',
              ExpressionAttributeValues: { ':now': input.createdAtIso },
            }),
          );
        } catch (err) {
          if (!isConditionalFailure(err)) throw err;
        }
      }

      const txItems: any[] = priorActive.slice(0, 90).map((old) => ({
        Update: {
          TableName: tables.otpsTable,
          Key: { scopeKey: old.scopeKey, sk: old.sk },
          UpdateExpression: 'SET invalidatedAt = :now',
          ConditionExpression: 'attribute_not_exists(usedAt) AND attribute_not_exists(invalidatedAt)',
          ExpressionAttributeValues: { ':now': input.createdAtIso },
        },
      }));
      txItems.push({
        Put: {
          TableName: tables.otpsTable,
          Item: newItem,
          ConditionExpression: 'attribute_not_exists(scopeKey) AND attribute_not_exists(sk)',
        },
      });

      try {
        await client.send(new TransactWriteCommand({ TransactItems: txItems }));
      } catch (err) {
        // Fallback if a concurrent request invalidated one of the prior items mid-flight
        if (!isConditionalFailure(err)) throw err;
        await client.send(
          new PutCommand({
            TableName: tables.otpsTable,
            Item: newItem,
            ConditionExpression: 'attribute_not_exists(scopeKey) AND attribute_not_exists(sk)',
          }),
        );
      }

      return mapDynamoItemToDbOtp(newItem);
    },

    async getLatestOtp(_userId, email, purpose) {
      const scopeKey = otpScopeKey(email, purpose);
      const items = await queryAllPages(
        client,
        {
          TableName: tables.otpsTable,
          KeyConditionExpression: 'scopeKey = :skKey',
          ExpressionAttributeValues: { ':skKey': scopeKey },
          ScanIndexForward: false,
          Limit: 1,
        },
        1,
      );
      return items[0] ? mapDynamoItemToDbOtp(items[0]) : null;
    },

    async countRecentOtps(email, purpose, sinceIso) {
      const scopeKey = otpScopeKey(email, purpose);
      const items = await queryAllPages(client, {
        TableName: tables.otpsTable,
        KeyConditionExpression: 'scopeKey = :skKey AND sk >= :since',
        ExpressionAttributeValues: { ':skKey': scopeKey, ':since': sinceIso },
      });
      return items.length;
    },

    async invalidateOtp(otp, invalidatedAtIso) {
      const scopeKey = otp.scope_key || otpScopeKey(otp.email, otp.purpose);
      const sk = otp.sk || `${otp.created_at}#${otp.id}`;
      try {
        await client.send(
          new UpdateCommand({
            TableName: tables.otpsTable,
            Key: { scopeKey, sk },
            UpdateExpression: 'SET invalidatedAt = :now',
            ConditionExpression: 'attribute_not_exists(usedAt)',
            ExpressionAttributeValues: { ':now': invalidatedAtIso },
          }),
        );
      } catch (err) {
        if (!isConditionalFailure(err)) throw err;
      }
    },

    async invalidateOtherUnusedOtps(_userId, email, purpose, excludeOtpId, invalidatedAtIso) {
      const scopeKey = otpScopeKey(email, purpose);
      const items = await queryAllPages(client, {
        TableName: tables.otpsTable,
        KeyConditionExpression: 'scopeKey = :skKey',
        FilterExpression: 'id <> :excludeId AND attribute_not_exists(usedAt) AND attribute_not_exists(invalidatedAt)',
        ExpressionAttributeValues: {
          ':skKey': scopeKey,
          ':excludeId': excludeOtpId,
        },
      });
      for (const item of items) {
        try {
          await client.send(
            new UpdateCommand({
              TableName: tables.otpsTable,
              Key: { scopeKey: item.scopeKey, sk: item.sk },
              UpdateExpression: 'SET invalidatedAt = :now',
              ConditionExpression: 'attribute_not_exists(usedAt) AND attribute_not_exists(invalidatedAt)',
              ExpressionAttributeValues: { ':now': invalidatedAtIso },
            }),
          );
        } catch (err) {
          if (!isConditionalFailure(err)) throw err;
        }
      }
    },

    async incrementAttempts(otp): Promise<IncrementAttemptResult> {
      const scopeKey = otp.scope_key || otpScopeKey(otp.email, otp.purpose);
      const sk = otp.sk || `${otp.created_at}#${otp.id}`;
      try {
        const resp = (await client.send(
          new UpdateCommand({
            TableName: tables.otpsTable,
            Key: { scopeKey, sk },
            UpdateExpression: 'SET attempts = attempts + :one',
            ConditionExpression: 'attempts < :maxAttempts AND attribute_not_exists(usedAt) AND attribute_not_exists(invalidatedAt)',
            ExpressionAttributeValues: {
              ':one': 1,
              ':maxAttempts': otp.max_attempts,
            },
            ReturnValues: 'ALL_NEW',
          }),
        )) as { Attributes?: Record<string, any> };
        const attempts = Number(resp.Attributes?.attempts ?? otp.attempts + 1);
        const remaining = Math.max(0, otp.max_attempts - attempts);
        return { lockedOut: remaining === 0, attempts, remaining };
      } catch (err) {
        if (isConditionalFailure(err)) {
          return { lockedOut: true, attempts: otp.max_attempts, remaining: 0 };
        }
        throw err;
      }
    },

    async consumeOtp(otp, nowIso) {
      const scopeKey = otp.scope_key || otpScopeKey(otp.email, otp.purpose);
      const sk = otp.sk || `${otp.created_at}#${otp.id}`;
      try {
        await client.send(
          new UpdateCommand({
            TableName: tables.otpsTable,
            Key: { scopeKey, sk },
            UpdateExpression: 'SET usedAt = :now',
            ConditionExpression:
              'attribute_not_exists(usedAt) AND attribute_not_exists(invalidatedAt) AND attempts < :maxAttempts AND expiresAt > :now',
            ExpressionAttributeValues: {
              ':now': nowIso,
              ':maxAttempts': otp.max_attempts,
            },
          }),
        );
        return true;
      } catch (err) {
        if (isConditionalFailure(err)) return false;
        throw err;
      }
    },

    async recordAndCheckUnknownReset(email, nowMs, cooldownMs, hourlyCap): Promise<UnknownResetThrottleResult> {
      const normalized = email.trim().toLowerCase();
      const scopeKey = otpScopeKey(normalized, 'unknown_reset');
      const sinceIso = new Date(nowMs - 60 * 60 * 1000).toISOString();
      const nowIso = new Date(nowMs).toISOString();

      const recentItems = await queryAllPages(client, {
        TableName: tables.otpsTable,
        KeyConditionExpression: 'scopeKey = :skKey AND sk >= :since',
        ExpressionAttributeValues: { ':skKey': scopeKey, ':since': sinceIso },
        ScanIndexForward: true,
      });

      const lastItem = recentItems[recentItems.length - 1];
      if (lastItem) {
        const elapsed = nowMs - new Date(String(lastItem.createdAt)).getTime();
        if (elapsed < cooldownMs) {
          return {
            allowed: false,
            reason: 'cooldown',
            retryAfterSeconds: Math.ceil((cooldownMs - elapsed) / 1000),
          };
        }
      }
      if (recentItems.length >= hourlyCap) {
        return {
          allowed: false,
          reason: 'hourly_cap',
        };
      }

      const eventId = crypto.randomUUID();
      await client.send(
        new PutCommand({
          TableName: tables.otpsTable,
          Item: {
            scopeKey,
            sk: `${nowIso}#${eventId}`,
            id: eventId,
            email: normalized,
            purpose: 'unknown_reset',
            createdAt: nowIso,
            ttlEpoch: Math.floor(nowMs / 1000) + 7200,
          },
        }),
      );

      return { allowed: true };
    },
  };

  const journeys: JourneyRepository = {
    async create(input: CreateJourneyInput) {
      const item = {
        userId: input.userId,
        journeyId: input.id,
        title: input.title,
        originLabel: input.originLabel,
        originLat: input.originLat,
        originLon: input.originLon,
        destinationLabel: input.destinationLabel,
        destinationLat: input.destinationLat,
        destinationLon: input.destinationLon,
        travelMode: input.travelMode,
        departureIso: input.departureIso,
        distanceKm: input.distanceKm,
        durationMin: input.durationMin,
        routeGeometryJson: input.routeGeometryJson,
        routeProvider: input.routeProvider,
        monitoringEnabled: false,
        monitorIntervalMin: 60,
        lastRiskScore: input.lastRiskScore,
        lastRiskCategory: input.lastRiskCategory,
        lastConfidenceScore: input.lastConfidenceScore,
        lastAssessmentJson: input.lastAssessmentJson,
        lastCheckedAt: input.lastCheckedAtIso,
        createdAt: input.createdAtIso,
        updatedAt: input.updatedAtIso,
        // Sparse MonitoredJourneysIndex attributes omitted when monitoringEnabled is false
      };

      await client.send(
        new PutCommand({
          TableName: tables.journeysTable,
          Item: item,
          ConditionExpression: 'attribute_not_exists(userId) AND attribute_not_exists(journeyId)',
        }),
      );

      return mapDynamoItemToDbJourney(item);
    },

    async listByUser(userId) {
      const items = await queryAllPages(client, {
        TableName: tables.journeysTable,
        KeyConditionExpression: 'userId = :uid',
        ExpressionAttributeValues: { ':uid': userId },
      });
      return items
        .map(mapDynamoItemToDbJourney)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    },

    async getByIdForUser(userId, journeyId) {
      const resp = (await client.send(
        new GetCommand({
          TableName: tables.journeysTable,
          Key: { userId, journeyId },
        }),
      )) as { Item?: Record<string, any> };
      return resp.Item ? mapDynamoItemToDbJourney(resp.Item) : null;
    },

    async deleteForUser(userId, journeyId) {
      try {
        await client.send(
          new DeleteCommand({
            TableName: tables.journeysTable,
            Key: { userId, journeyId },
            ConditionExpression: 'attribute_exists(userId) AND attribute_exists(journeyId)',
          }),
        );
        return true;
      } catch (err) {
        if (isConditionalFailure(err)) return false;
        throw err;
      }
    },

    async updateAssessmentForUser(userId, journeyId, input: UpdateJourneyAssessmentInput) {
      const includeRoute =
        input.distanceKm !== undefined &&
        input.durationMin !== undefined &&
        input.routeGeometryJson !== undefined;

      const exprParts = [
        'lastRiskScore = :riskScore',
        'lastRiskCategory = :riskCat',
        'lastConfidenceScore = :confScore',
        'lastAssessmentJson = :assJson',
        'lastCheckedAt = :checkedAt',
        'updatedAt = :updatedAt',
      ];
      const values: Record<string, any> = {
        ':riskScore': input.lastRiskScore,
        ':riskCat': input.lastRiskCategory,
        ':confScore': input.lastConfidenceScore,
        ':assJson': input.lastAssessmentJson,
        ':checkedAt': input.lastCheckedAtIso,
        ':updatedAt': input.updatedAtIso,
      };
      if (includeRoute) {
        exprParts.push('distanceKm = :distKm', 'durationMin = :durMin', 'routeGeometryJson = :geomJson');
        values[':distKm'] = input.distanceKm;
        values[':durMin'] = input.durationMin;
        values[':geomJson'] = input.routeGeometryJson;
      }

      await client.send(
        new UpdateCommand({
          TableName: tables.journeysTable,
          Key: { userId, journeyId },
          UpdateExpression: `SET ${exprParts.join(', ')}`,
          ConditionExpression: 'attribute_exists(userId) AND attribute_exists(journeyId)',
          ExpressionAttributeValues: values,
        }),
      );
    },

    async updateMonitoringForUser(userId, journeyId, enabled, intervalMin, updatedAtIso) {
      const existing = await journeys.getByIdForUser(userId, journeyId);
      if (!existing) return null;

      try {
        const updateExpr = enabled
          ? 'SET monitoringEnabled = :enabled, monitorIntervalMin = :intervalMin, updatedAt = :updatedAt, monitoredPartition = :mp, monitoredDepartureIso = :mdep'
          : 'SET monitoringEnabled = :enabled, monitorIntervalMin = :intervalMin, updatedAt = :updatedAt REMOVE monitoredPartition, monitoredDepartureIso';

        const values: Record<string, any> = {
          ':enabled': enabled,
          ':intervalMin': intervalMin,
          ':updatedAt': updatedAtIso,
        };
        if (enabled) {
          values[':mp'] = 'MONITORED';
          values[':mdep'] = existing.departure_iso;
        }

        const resp = (await client.send(
          new UpdateCommand({
            TableName: tables.journeysTable,
            Key: { userId, journeyId },
            UpdateExpression: updateExpr,
            ConditionExpression: 'attribute_exists(userId) AND attribute_exists(journeyId)',
            ExpressionAttributeValues: values,
            ReturnValues: 'ALL_NEW',
          }),
        )) as { Attributes?: Record<string, any> };
        return resp.Attributes ? mapDynamoItemToDbJourney(resp.Attributes) : null;
      } catch (err) {
        if (isConditionalFailure(err)) return null;
        throw err;
      }
    },

    async updateMonitorCheckOnly(userId, journeyId, nowIso) {
      await client.send(
        new UpdateCommand({
          TableName: tables.journeysTable,
          Key: { userId, journeyId },
          UpdateExpression: 'SET lastCheckedAt = :now, updatedAt = :now',
          ConditionExpression: 'attribute_exists(userId) AND attribute_exists(journeyId)',
          ExpressionAttributeValues: { ':now': nowIso },
        }),
      );
    },

    async listActiveMonitored(nowIso) {
      const items = await queryAllPages(client, {
        TableName: tables.journeysTable,
        IndexName: DYNAMO_INDEXES.journeysMonitoredIndex,
        KeyConditionExpression: 'monitoredPartition = :mp AND monitoredDepartureIso > :nowIso',
        ExpressionAttributeValues: {
          ':mp': 'MONITORED',
          ':nowIso': nowIso,
        },
      });
      return items.map(mapDynamoItemToDbJourney);
    },
  };

  const assessments: AssessmentRepository = {
    async create(input: CreateAssessmentInput) {
      await client.send(
        new PutCommand({
          TableName: tables.assessmentsTable,
          Item: {
            userJourneyKey: `${input.userId}#${input.journeyId}`,
            sk: `${input.createdAtIso}#${input.id}`,
            id: input.id,
            journeyId: input.journeyId,
            userId: input.userId,
            departureIso: input.departureIso,
            riskScore: input.riskScore,
            riskCategory: input.riskCategory,
            confidenceScore: input.confidenceScore,
            assessmentStatus: input.assessmentStatus,
            dataStatus: input.dataStatus,
            assessmentJson: input.assessmentJson,
            createdAt: input.createdAtIso,
          },
        }),
      );
    },

    async listByJourneyForUser(userId, journeyId, limit = 20): Promise<DbAssessmentSummary[]> {
      const items = await queryAllPages(
        client,
        {
          TableName: tables.assessmentsTable,
          KeyConditionExpression: 'userJourneyKey = :ujKey',
          ExpressionAttributeValues: { ':ujKey': `${userId}#${journeyId}` },
          ScanIndexForward: false,
          Limit: limit,
        },
        limit,
      );
      return items.map((item) => ({
        id: String(item.id),
        departure_iso: String(item.departureIso),
        risk_score: item.riskScore ?? null,
        risk_category: String(item.riskCategory),
        confidence_score: Number(item.confidenceScore),
        assessment_status: String(item.assessmentStatus),
        data_status: String(item.dataStatus),
        created_at: String(item.createdAt),
      }));
    },
  };

  const alerts: AlertRepository = {
    async createDeduplicated(input: CreateAlertInput) {
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: tables.alertsTable,
                  Item: {
                    userId: input.userId,
                    sk: `dedupe#${input.dedupeKey}`,
                    dedupeKey: input.dedupeKey,
                    alertId: input.id,
                    createdAt: input.createdAtIso,
                  },
                  ConditionExpression: 'attribute_not_exists(userId) AND attribute_not_exists(sk)',
                },
              },
              {
                Put: {
                  TableName: tables.alertsTable,
                  Item: {
                    userId: input.userId,
                    sk: `${input.createdAtIso}#${input.id}`,
                    id: input.id,
                    journeyId: input.journeyId,
                    alertType: input.alertType,
                    journeyTitle: input.journeyTitle,
                    triggeringCondition: input.triggeringCondition,
                    sourceTimestamp: input.sourceTimestamp,
                    dedupeKey: input.dedupeKey,
                    isRead: 0,
                    deliveryChannel: input.deliveryChannel,
                    createdAt: input.createdAtIso,
                  },
                  ConditionExpression: 'attribute_not_exists(userId) AND attribute_not_exists(sk)',
                },
              },
            ],
          }),
        );
        return { id: input.id, createdAt: input.createdAtIso };
      } catch (err) {
        if (isConditionalFailure(err)) {
          return null;
        }
        throw err;
      }
    },

    async listByUser(userId, limit = 50) {
      const items = await queryAllPages(
        client,
        {
          TableName: tables.alertsTable,
          KeyConditionExpression: 'userId = :uid AND sk BETWEEN :minSk AND :maxSk',
          ExpressionAttributeValues: {
            ':uid': userId,
            ':minSk': '0',
            ':maxSk': '9~',
          },
          ScanIndexForward: false,
          Limit: limit,
        },
        limit,
      );
      return items.map(mapDynamoItemToDbAlert);
    },

    async listByJourneyForUser(userId, journeyId) {
      const items = await queryAllPages(client, {
        TableName: tables.alertsTable,
        KeyConditionExpression: 'userId = :uid AND sk BETWEEN :minSk AND :maxSk',
        FilterExpression: 'journeyId = :jid',
        ExpressionAttributeValues: {
          ':uid': userId,
          ':minSk': '0',
          ':maxSk': '9~',
          ':jid': journeyId,
        },
        ScanIndexForward: false,
      });
      return items.map(mapDynamoItemToDbAlert);
    },

    async markReadForUser(userId, alertId) {
      const matches = await queryAllPages(
        client,
        {
          TableName: tables.alertsTable,
          KeyConditionExpression: 'userId = :uid AND sk BETWEEN :minSk AND :maxSk',
          FilterExpression: 'id = :aid',
          ExpressionAttributeValues: {
            ':uid': userId,
            ':minSk': '0',
            ':maxSk': '9~',
            ':aid': alertId,
          },
        },
        1,
      );
      if (!matches[0]) return false;

      try {
        await client.send(
          new UpdateCommand({
            TableName: tables.alertsTable,
            Key: { userId, sk: matches[0].sk },
            UpdateExpression: 'SET isRead = :one',
            ConditionExpression: 'attribute_exists(userId) AND attribute_exists(sk)',
            ExpressionAttributeValues: { ':one': 1 },
          }),
        );
        return true;
      } catch (err) {
        if (isConditionalFailure(err)) return false;
        throw err;
      }
    },
  };

  const hazards: HazardRepository = {
    async create(input: CreateHazardInput) {
      const ttlEpoch = Math.floor(new Date(input.expiresAtIso).getTime() / 1000);
      const item = {
        regionScope: 'INDIA',
        sk: `${input.expiresAtIso}#${input.id}`,
        id: input.id,
        hazardId: input.id,
        userId: input.userId,
        category: input.category,
        severity: input.severity,
        description: input.description,
        latitude: input.latitude,
        longitude: input.longitude,
        locationLabel: input.locationLabel,
        reportedAt: input.reportedAtIso,
        expiresAt: input.expiresAtIso,
        ttlEpoch,
      };
      await client.send(
        new PutCommand({
          TableName: tables.hazardsTable,
          Item: item,
        }),
      );
      return mapDynamoItemToDbHazard(item);
    },

    async listActive(nowIso, limit = 100) {
      const items = await queryAllPages(client, {
        TableName: tables.hazardsTable,
        KeyConditionExpression: 'regionScope = :scope AND sk > :nowIso',
        ExpressionAttributeValues: {
          ':scope': 'INDIA',
          ':nowIso': nowIso,
        },
      });
      return items
        .map(mapDynamoItemToDbHazard)
        .filter((h) => h.expires_at > nowIso)
        .sort((a, b) => b.reported_at.localeCompare(a.reported_at))
        .slice(0, limit);
    },

    async deleteForUser(userId, hazardId) {
      const owned = await queryAllPages(
        client,
        {
          TableName: tables.hazardsTable,
          IndexName: DYNAMO_INDEXES.hazardsUserIndex,
          KeyConditionExpression: 'userId = :uid AND hazardId = :hid',
          ExpressionAttributeValues: {
            ':uid': userId,
            ':hid': hazardId,
          },
          Limit: 1,
        },
        1,
      );
      if (!owned[0]) return false;

      try {
        await client.send(
          new DeleteCommand({
            TableName: tables.hazardsTable,
            Key: {
              regionScope: owned[0].regionScope,
              sk: owned[0].sk,
            },
            ConditionExpression: 'userId = :uid',
            ExpressionAttributeValues: { ':uid': userId },
          }),
        );
        return true;
      } catch (err) {
        if (isConditionalFailure(err)) return false;
        throw err;
      }
    },
  };

  return {
    kind: 'dynamodb',
    users,
    otps,
    journeys,
    assessments,
    alerts,
    hazards,
  };
}
