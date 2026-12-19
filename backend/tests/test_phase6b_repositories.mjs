import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  createDataStore,
  createDynamoDataStore,
  createSqliteDataStore,
  db,
  DuplicateEmailError,
  getDataStore,
  getDataStoreMode,
  initializeSqliteDatabase,
  readDynamoTableConfig,
  resetDataStoreForTests,
  setDataStoreForTests,
  validateDatabaseConfig,
} from '../src/server/db.ts';
import { hashOtp, hashPassword } from '../src/server/auth.ts';
import { runMonitorCheckForJourney } from '../src/server/monitoring.ts';
import { createKohraApp } from '../../server.ts';

const TEST_TABLES = {
  usersTable: 'kohra-users-test',
  emailLookupTable: 'kohra-email-lookup-test',
  otpsTable: 'kohra-otps-test',
  journeysTable: 'kohra-journeys-test',
  assessmentsTable: 'kohra-assessments-test',
  alertsTable: 'kohra-alerts-test',
  hazardsTable: 'kohra-hazards-test',
};

class ConditionalCheckFailedException extends Error {
  constructor(message = 'The conditional request failed') {
    super(message);
    this.name = 'ConditionalCheckFailedException';
  }
}

class TransactionCanceledException extends Error {
  constructor(reasons) {
    super('Transaction cancelled, please refer cancellation reasons for specific reasons');
    this.name = 'TransactionCanceledException';
    this.CancellationReasons = reasons;
  }
}

function deepClone(obj) {
  return obj === undefined ? obj : JSON.parse(JSON.stringify(obj));
}

/**
 * In-memory AWS DynamoDB DocumentClient simulator supporting:
 * - PK/SK uniqueness, GSIs (EmailIndex, MonitoredJourneysIndex, UserHazardsIndex)
 * - ConditionExpression, KeyConditionExpression, FilterExpression
 * - UpdateExpression (SET, ADD, REMOVE) + ReturnValues: 'ALL_NEW'
 * - Forced multi-page LastEvaluatedKey pagination (pageSize = 2 by default)
 * - Atomic TransactWriteCommand rollback & ConditionalCheckFailed cancellation reasons
 * - Rejects ScanCommand (asserting zero full-table scans)
 */
class InMemoryDynamoDocClient {
  constructor(tables, pageSize = 2) {
    this.tables = new Map();
    this.pageSize = pageSize;
    this.commandLog = [];
    for (const name of Object.values(tables)) {
      this.tables.set(name, []);
    }
  }

  getTableRows(tableName) {
    const rows = this.tables.get(tableName);
    if (!rows) {
      throw new Error(`ResourceNotFoundException: Table ${tableName} does not exist`);
    }
    return rows;
  }

  getKeyFields(tableName) {
    switch (tableName) {
      case TEST_TABLES.usersTable:
        return ['userId'];
      case TEST_TABLES.emailLookupTable:
        return ['email'];
      case TEST_TABLES.otpsTable:
        return ['scopeKey', 'sk'];
      case TEST_TABLES.journeysTable:
        return ['userId', 'journeyId'];
      case TEST_TABLES.assessmentsTable:
        return ['userJourneyKey', 'sk'];
      case TEST_TABLES.alertsTable:
        return ['userId', 'sk'];
      case TEST_TABLES.hazardsTable:
        return ['regionScope', 'sk'];
      default:
        throw new Error(`Unknown table ${tableName}`);
    }
  }

  findIndex(tableName, key) {
    const rows = this.getTableRows(tableName);
    const [pk, sk] = this.getKeyFields(tableName);
    return rows.findIndex((r) => r[pk] === key[pk] && (!sk || r[sk] === key[sk]));
  }

  evalCondition(expr, item, values = {}) {
    if (!expr) return true;
    const clauses = expr.split(/\s+AND\s+/);
    for (const rawClause of clauses) {
      const clause = rawClause.trim();
      let m = clause.match(/^attribute_not_exists\(([^)]+)\)$/);
      if (m) {
        const attr = m[1].trim();
        if (item && item[attr] !== undefined && item[attr] !== null) return false;
        continue;
      }
      m = clause.match(/^attribute_exists\(([^)]+)\)$/);
      if (m) {
        const attr = m[1].trim();
        if (!item || item[attr] === undefined || item[attr] === null) return false;
        continue;
      }
      m = clause.match(/^(\w+)\s*(=|<>|<|>|<=|>=)\s*(:\w+)$/);
      if (m) {
        const [, attr, op, valKey] = m;
        const left = item ? item[attr] : undefined;
        const right = values[valKey];
        if (left === undefined) return false;
        if (op === '=' && left !== right) return false;
        if (op === '<>' && left === right) return false;
        if (op === '<' && !(left < right)) return false;
        if (op === '>' && !(left > right)) return false;
        if (op === '<=' && !(left <= right)) return false;
        if (op === '>=' && !(left >= right)) return false;
        continue;
      }
      throw new Error(`Unsupported Condition/FilterExpression clause in mock: ${clause}`);
    }
    return true;
  }

  applyUpdate(item, updateExpr, values = {}) {
    const next = deepClone(item);
    let work = updateExpr.trim();
    const removeMatch = work.match(/\bREMOVE\s+(.+)$/);
    if (removeMatch) {
      const removeAttrs = removeMatch[1].split(',').map((s) => s.trim());
      for (const attr of removeAttrs) {
        delete next[attr];
      }
      work = work.slice(0, removeMatch.index).trim();
    }

    const addMatch = work.match(/\bADD\s+(.+)$/);
    if (addMatch) {
      const parts = addMatch[1].split(',').map((s) => s.trim());
      for (const p of parts) {
        const m = p.match(/^(\w+)\s+(:\w+)$/);
        if (!m) throw new Error(`Unsupported ADD clause: ${p}`);
        next[m[1]] = Number(next[m[1]] ?? 0) + Number(values[m[2]]);
      }
      work = work.slice(0, addMatch.index).trim();
    }

    if (work.startsWith('SET ')) {
      const assigns = work.slice(4).split(',').map((s) => s.trim());
      for (const assign of assigns) {
        let m = assign.match(/^(\w+)\s*=\s*(\w+)\s*\+\s*(:\w+)$/);
        if (m) {
          next[m[1]] = Number(next[m[2]] ?? 0) + Number(values[m[3]]);
          continue;
        }
        m = assign.match(/^(\w+)\s*=\s*(:\w+)$/);
        if (m) {
          next[m[1]] = deepClone(values[m[2]]);
          continue;
        }
        throw new Error(`Unsupported SET clause: ${assign}`);
      }
    }

    return next;
  }

  getKeyPropsForQuery(tableName, indexName) {
    if (!indexName) return this.getKeyFields(tableName);
    if (tableName === TEST_TABLES.usersTable && indexName === 'EmailIndex') return ['email'];
    if (tableName === TEST_TABLES.journeysTable && indexName === 'MonitoredJourneysIndex') {
      return ['monitoredPartition', 'monitoredDepartureIso'];
    }
    if (tableName === TEST_TABLES.hazardsTable && indexName === 'UserHazardsIndex') {
      return ['userId', 'hazardId'];
    }
    throw new Error(`Unknown index ${indexName} on ${tableName}`);
  }

  evalKeyCondition(keyExpr, item, values) {
    // Protect "BETWEEN :lo AND :hi" before splitting top-level AND clauses
    const normalizedExpr = keyExpr.replace(
      /\b(\w+)\s+BETWEEN\s+(:\w+)\s+AND\s+(:\w+)/g,
      '$1__BETWEEN__$2__TO__$3',
    );
    const clauses = normalizedExpr.split(/\s+AND\s+/);
    for (const raw of clauses) {
      const clause = raw.trim();
      let m = clause.match(/^(\w+)__BETWEEN__(:\w+)__TO__(:\w+)$/);
      if (m) {
        const [, attr, loKey, hiKey] = m;
        const val = item[attr];
        if (val === undefined || val < values[loKey] || val > values[hiKey]) return false;
        continue;
      }
      m = clause.match(/^(\w+)\s*(=|>|>=|<|<=)\s*(:\w+)$/);
      if (m) {
        const [, attr, op, valKey] = m;
        const left = item[attr];
        const right = values[valKey];
        if (left === undefined) return false;
        if (op === '=' && left !== right) return false;
        if (op === '>' && !(left > right)) return false;
        if (op === '>=' && !(left >= right)) return false;
        if (op === '<' && !(left < right)) return false;
        if (op === '<=' && !(left <= right)) return false;
        continue;
      }
      throw new Error(`Unsupported KeyConditionExpression clause: ${clause}`);
    }
    return true;
  }

  executeWriteSync(command) {
    if (command instanceof PutCommand) {
      const { TableName, Item, ConditionExpression, ExpressionAttributeValues } = command.input;
      const rows = this.getTableRows(TableName);
      const idx = this.findIndex(TableName, Item);
      const existing = idx >= 0 ? rows[idx] : undefined;
      if (!this.evalCondition(ConditionExpression, existing, ExpressionAttributeValues)) {
        throw new ConditionalCheckFailedException();
      }
      if (idx >= 0) rows[idx] = deepClone(Item);
      else rows.push(deepClone(Item));
      return {};
    }

    if (command instanceof DeleteCommand) {
      const { TableName, Key, ConditionExpression, ExpressionAttributeValues } = command.input;
      const rows = this.getTableRows(TableName);
      const idx = this.findIndex(TableName, Key);
      const existing = idx >= 0 ? rows[idx] : undefined;
      if (!this.evalCondition(ConditionExpression, existing, ExpressionAttributeValues)) {
        throw new ConditionalCheckFailedException();
      }
      if (idx >= 0) rows.splice(idx, 1);
      return {};
    }

    if (command instanceof UpdateCommand) {
      const { TableName, Key, UpdateExpression, ConditionExpression, ExpressionAttributeValues, ReturnValues } =
        command.input;
      const rows = this.getTableRows(TableName);
      const idx = this.findIndex(TableName, Key);
      const existing = idx >= 0 ? rows[idx] : undefined;
      if (!this.evalCondition(ConditionExpression, existing, ExpressionAttributeValues)) {
        throw new ConditionalCheckFailedException();
      }
      const base = existing ? existing : { ...Key };
      const updated = this.applyUpdate(base, UpdateExpression, ExpressionAttributeValues);
      if (idx >= 0) rows[idx] = updated;
      else rows.push(updated);
      return ReturnValues === 'ALL_NEW' ? { Attributes: deepClone(updated) } : {};
    }

    throw new Error(`Unsupported write command in mock: ${command?.constructor?.name}`);
  }

  async send(command) {
    const cmdName = command?.constructor?.name || 'UnknownCommand';
    this.commandLog.push(cmdName);

    if (cmdName === 'ScanCommand') {
      throw new Error('ScanCommand is prohibited in production DynamoDB repositories.');
    }

    if (command instanceof GetCommand) {
      const { TableName, Key } = command.input;
      const idx = this.findIndex(TableName, Key);
      const rows = this.getTableRows(TableName);
      return { Item: idx >= 0 ? deepClone(rows[idx]) : undefined };
    }

    if (command instanceof PutCommand || command instanceof DeleteCommand || command instanceof UpdateCommand) {
      return this.executeWriteSync(command);
    }

    if (command instanceof QueryCommand) {
      const {
        TableName,
        IndexName,
        KeyConditionExpression,
        FilterExpression,
        ExpressionAttributeValues,
        ScanIndexForward = true,
        Limit,
        ExclusiveStartKey,
      } = command.input;
      const rows = this.getTableRows(TableName);
      const [, skProp] = this.getKeyPropsForQuery(TableName, IndexName);

      const matched = rows.filter((r) =>
        this.evalKeyCondition(KeyConditionExpression, r, ExpressionAttributeValues || {}),
      );

      if (skProp) {
        matched.sort((a, b) => {
          const cmp = String(a[skProp]).localeCompare(String(b[skProp]));
          return ScanIndexForward ? cmp : -cmp;
        });
      }

      const startIdx = ExclusiveStartKey?.offset ? Number(ExclusiveStartKey.offset) : 0;
      const effectivePageLimit = Limit !== undefined ? Math.min(Limit, this.pageSize) : this.pageSize;
      const pageRaw = matched.slice(startIdx, startIdx + effectivePageLimit);
      const nextOffset = startIdx + pageRaw.length;
      const hasMore = nextOffset < matched.length;

      const filtered = pageRaw
        .filter((r) => this.evalCondition(FilterExpression, r, ExpressionAttributeValues || {}))
        .map((r) => deepClone(r));

      return {
        Items: filtered,
        ...(hasMore ? { LastEvaluatedKey: { offset: nextOffset } } : {}),
      };
    }

    if (command instanceof TransactWriteCommand) {
      const items = command.input.TransactItems || [];
      const snapshot = new Map();
      for (const [k, v] of this.tables.entries()) {
        snapshot.set(k, deepClone(v));
      }

      const reasons = items.map(() => ({ Code: 'None' }));
      let failed = false;

      for (let i = 0; i < items.length; i++) {
        const op = items[i];
        try {
          if (op.Put) {
            this.executeWriteSync(new PutCommand(op.Put));
          } else if (op.Update) {
            this.executeWriteSync(new UpdateCommand(op.Update));
          } else if (op.Delete) {
            this.executeWriteSync(new DeleteCommand(op.Delete));
          }
        } catch (err) {
          if (err instanceof ConditionalCheckFailedException) {
            reasons[i] = { Code: 'ConditionalCheckFailed' };
            failed = true;
          } else {
            this.tables = snapshot;
            throw err;
          }
        }
      }

      if (failed) {
        this.tables = snapshot;
        throw new TransactionCanceledException(reasons);
      }
      return {};
    }

    throw new Error(`Unsupported command in mock: ${cmdName}`);
  }
}

async function withEnv(overrides, fn) {
  const previous = {};
  for (const key of Object.keys(overrides)) {
    previous[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined;
    if (overrides[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = overrides[key];
    }
  }
  try {
    await fn();
  } finally {
    for (const key of Object.keys(previous)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    resetDataStoreForTests();
  }
}

async function testConfigurationAndStartupValidation() {
  console.log('1. Testing DataStore config validation & fail-fast DynamoDB mode...');
  await withEnv(
    {
      DATA_STORE: undefined,
      AWS_DYNAMODB_USERS_TABLE: undefined,
    },
    () => {
      assert.equal(getDataStoreMode(), 'sqlite');
      assert.equal(validateDatabaseConfig().mode, 'sqlite');
    },
  );

  await withEnv({ DATA_STORE: 'postgres' }, () => {
    assert.throws(() => getDataStoreMode(), /Invalid DATA_STORE/);
  });

  // Missing DynamoDB table vars must fail fast and NEVER fall back to SQLite
  await withEnv(
    {
      NODE_ENV: 'development',
      DATA_STORE: 'dynamodb',
      AWS_DYNAMODB_USERS_TABLE: 'users-tbl',
      AWS_DYNAMODB_EMAIL_LOOKUP_TABLE: undefined,
      AWS_DYNAMODB_OTPS_TABLE: undefined,
      AWS_DYNAMODB_JOURNEYS_TABLE: undefined,
      AWS_DYNAMODB_ASSESSMENTS_TABLE: undefined,
      AWS_DYNAMODB_ALERTS_TABLE: undefined,
      AWS_DYNAMODB_HAZARDS_TABLE: undefined,
    },
    async () => {
      assert.equal(getDataStoreMode(), 'dynamodb');
      assert.throws(() => readDynamoTableConfig(), /AWS_DYNAMODB_EMAIL_LOOKUP_TABLE/);
      assert.throws(() => validateDatabaseConfig(), /Refusing to fall back to SQLite/);
      assert.throws(() => getDataStore(), /Refusing to fall back to SQLite/);
      assert.throws(() => createDataStore(), /Refusing to fall back to SQLite/);
      await assert.rejects(() => createKohraApp({ mountVite: false }), /Refusing to fall back to SQLite/);
      assert.throws(() => db.prepare('SELECT 1'), /Direct SQLite `db` access is disabled/);
    },
  );

  // Full DynamoDB table config succeeds and reports awsDynamoConfigured: true in /api/health
  await withEnv(
    {
      NODE_ENV: 'development',
      DATA_STORE: 'dynamodb',
      AWS_REGION: 'ap-south-1',
      AWS_DYNAMODB_USERS_TABLE: TEST_TABLES.usersTable,
      AWS_DYNAMODB_EMAIL_LOOKUP_TABLE: TEST_TABLES.emailLookupTable,
      AWS_DYNAMODB_OTPS_TABLE: TEST_TABLES.otpsTable,
      AWS_DYNAMODB_JOURNEYS_TABLE: TEST_TABLES.journeysTable,
      AWS_DYNAMODB_ASSESSMENTS_TABLE: TEST_TABLES.assessmentsTable,
      AWS_DYNAMODB_ALERTS_TABLE: TEST_TABLES.alertsTable,
      AWS_DYNAMODB_HAZARDS_TABLE: TEST_TABLES.hazardsTable,
    },
    async () => {
      const cfg = validateDatabaseConfig();
      assert.equal(cfg.mode, 'dynamodb');
      assert.equal(cfg.tables?.usersTable, TEST_TABLES.usersTable);

      const app = await createKohraApp({ mountVite: false });
      const srv = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      try {
        const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/health`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.integrations.awsDynamoConfigured, true);
      } finally {
        await new Promise((resolve) => srv.close(resolve));
      }
    },
  );
}

async function runRepositoryContractSuite(label, createStoreFn) {
  console.log(`Running repository contract suite for [${label}]...`);
  const store = createStoreFn();
  const baseNow = Date.now();
  const isoAt = (offsetMs) => new Date(baseNow + offsetMs).toISOString();

  // 1. User creation, findById, findByEmail, duplicate email error
  const userAId = crypto.randomUUID();
  const userBId = crypto.randomUUID();
  const pwHash = await hashPassword('SafePass@123');
  const userA = await store.users.createUser({
    id: userAId,
    fullName: 'Aarav Sharma',
    email: 'Aarav@Example.IN',
    passwordHash: pwHash,
    phone: '+91-9811001100',
    preferredLanguage: 'hi',
    nowIso: isoAt(0),
  });
  assert.equal(userA.email, 'aarav@example.in');
  assert.equal(userA.preferred_language, 'hi');
  assert.equal(userA.token_version, 1);

  await assert.rejects(
    () =>
      store.users.createUser({
        id: crypto.randomUUID(),
        fullName: 'Duplicate User',
        email: 'aarav@example.in',
        passwordHash: pwHash,
        phone: null,
        preferredLanguage: 'en',
        nowIso: isoAt(10),
      }),
    DuplicateEmailError,
  );

  const fetchedById = await store.users.findById(userAId);
  const fetchedByEmail = await store.users.findByEmail('  AARAV@EXAMPLE.IN ');
  assert.equal(fetchedById?.id, userAId);
  assert.equal(fetchedByEmail?.id, userAId);

  // 2. markEmailVerified & updateProfile & updatePasswordAndRevokeSessions
  const verified = await store.users.markEmailVerified(userAId, isoAt(100));
  assert.equal(verified?.email_verified, 1);

  const updatedProfile = await store.users.updateProfile(userAId, {
    fullName: 'Aarav K. Sharma',
    phone: null,
    defaultTravelMode: 'bus',
    riskAlertThreshold: 60,
    alertEmailEnabled: false,
    alertInappEnabled: true,
    preferredLanguage: 'or',
    updatedAtIso: isoAt(200),
  });
  assert.equal(updatedProfile?.full_name, 'Aarav K. Sharma');
  assert.equal(updatedProfile?.default_travel_mode, 'bus');
  assert.equal(updatedProfile?.risk_alert_threshold, 60);
  assert.equal(updatedProfile?.alert_email_enabled, 0);
  assert.equal(updatedProfile?.preferred_language, 'or');

  const pwUpdated = await store.users.updatePasswordAndRevokeSessions(
    userAId,
    await hashPassword('NewPass@456'),
    isoAt(300),
  );
  assert.equal(Number(pwUpdated?.token_version), 2);

  // Create userB for isolation assertions
  await store.users.createUser({
    id: userBId,
    fullName: 'Meera Nair',
    email: 'meera@example.in',
    passwordHash: pwHash,
    phone: null,
    preferredLanguage: 'ml',
    nowIso: isoAt(350),
  });

  // 3. OTP issue invalidates previous active OTP, getLatestOtp, countRecentOtps
  const otp1 = await store.otps.issueOtp({
    id: crypto.randomUUID(),
    userId: userAId,
    email: 'aarav@example.in',
    otpHash: hashOtp('111111', userAId, 'email_verification'),
    purpose: 'email_verification',
    expiresAtIso: isoAt(600_000),
    maxAttempts: 5,
    requestIp: '127.0.0.1',
    createdAtIso: isoAt(400),
  });
  const otp2 = await store.otps.issueOtp({
    id: crypto.randomUUID(),
    userId: userAId,
    email: 'aarav@example.in',
    otpHash: hashOtp('222222', userAId, 'email_verification'),
    purpose: 'email_verification',
    expiresAtIso: isoAt(600_000),
    maxAttempts: 5,
    requestIp: '127.0.0.1',
    createdAtIso: isoAt(500),
  });

  const latestOtp = await store.otps.getLatestOtp(userAId, 'aarav@example.in', 'email_verification');
  assert.equal(latestOtp?.id, otp2.id);
  assert.equal(await store.otps.consumeOtp(otp1, isoAt(510)), false, 'Prior OTP should be invalidated');

  const countRecent = await store.otps.countRecentOtps('aarav@example.in', 'email_verification', isoAt(390));
  assert.equal(countRecent, 2);

  // 4. OTP incrementAttempts lockout + consumeOtp one-time use + expiry check
  for (let i = 1; i <= 5; i++) {
    const res = await store.otps.incrementAttempts(otp2);
    assert.equal(res.attempts, i);
    assert.equal(res.remaining, 5 - i);
    assert.equal(res.lockedOut, i === 5);
  }
  const overLock = await store.otps.incrementAttempts(otp2);
  assert.equal(overLock.lockedOut, true);
  assert.equal(await store.otps.consumeOtp(otp2, isoAt(600)), false, 'Locked OTP cannot be consumed');

  const otp3 = await store.otps.issueOtp({
    id: crypto.randomUUID(),
    userId: userAId,
    email: 'aarav@example.in',
    otpHash: hashOtp('333333', userAId, 'password_reset'),
    purpose: 'password_reset',
    expiresAtIso: isoAt(600_000),
    maxAttempts: 5,
    requestIp: '127.0.0.1',
    createdAtIso: isoAt(700),
  });
  assert.equal(await store.otps.consumeOtp(otp3, isoAt(750)), true);
  assert.equal(await store.otps.consumeOtp(otp3, isoAt(760)), false, 'Consumed OTP cannot be replayed');

  const expiredOtp = await store.otps.issueOtp({
    id: crypto.randomUUID(),
    userId: userAId,
    email: 'aarav@example.in',
    otpHash: hashOtp('444444', userAId, 'password_reset'),
    purpose: 'password_reset',
    expiresAtIso: isoAt(800),
    maxAttempts: 5,
    requestIp: '127.0.0.1',
    createdAtIso: isoAt(790),
  });
  assert.equal(await store.otps.consumeOtp(expiredOtp, isoAt(900)), false, 'Expired OTP cannot be consumed');

  // 5. Persistent unknown-email reset throttling
  const t1 = await store.otps.recordAndCheckUnknownReset('ghost@example.in', baseNow + 1000, 60_000, 3);
  assert.equal(t1.allowed, true);
  const tCooldown = await store.otps.recordAndCheckUnknownReset('ghost@example.in', baseNow + 20_000, 60_000, 3);
  assert.equal(tCooldown.allowed, false);
  assert.equal(tCooldown.reason, 'cooldown');
  assert.ok((tCooldown.retryAfterSeconds || 0) >= 39);
  const t2 = await store.otps.recordAndCheckUnknownReset('ghost@example.in', baseNow + 70_000, 60_000, 3);
  assert.equal(t2.allowed, true);
  const t3 = await store.otps.recordAndCheckUnknownReset('ghost@example.in', baseNow + 140_000, 60_000, 3);
  assert.equal(t3.allowed, true);
  const tCap = await store.otps.recordAndCheckUnknownReset('ghost@example.in', baseNow + 210_000, 60_000, 3);
  assert.equal(tCap.allowed, false);
  assert.equal(tCap.reason, 'hourly_cap');

  // 6. Journeys CRUD, multi-item listing, sparse MonitoredJourneysIndex, and user isolation
  const createdJourneyIds = [];
  for (let i = 0; i < 5; i++) {
    const jId = crypto.randomUUID();
    createdJourneyIds.push(jId);
    await store.journeys.create({
      id: jId,
      userId: userAId,
      title: `NH-44 Run ${i}`,
      originLabel: 'Delhi',
      originLat: 28.61,
      originLon: 77.21,
      destinationLabel: 'Agra',
      destinationLat: 27.17,
      destinationLon: 78.01,
      travelMode: 'car',
      departureIso: isoAt(3_600_000 + i * 60_000),
      distanceKm: 210,
      durationMin: 200,
      routeGeometryJson: '[[28.61,77.21],[27.17,78.01]]',
      routeProvider: 'OSRM',
      lastRiskScore: 30 + i,
      lastRiskCategory: 'Moderate',
      lastConfidenceScore: 84,
      lastAssessmentJson: JSON.stringify({ risk_score: 30 + i, segments: [] }),
      lastCheckedAtIso: isoAt(1000 + i),
      createdAtIso: isoAt(1000 + i * 10),
      updatedAtIso: isoAt(1000 + i * 10),
    });
  }

  const userAJourneys = await store.journeys.listByUser(userAId);
  assert.equal(userAJourneys.length, 5);
  assert.equal(userAJourneys[0].id, createdJourneyIds[4], 'Journeys ordered newest first');
  assert.equal(await store.journeys.getByIdForUser(userBId, createdJourneyIds[0]), null, 'Cross-user read blocked');
  assert.equal(await store.journeys.deleteForUser(userBId, createdJourneyIds[0]), false, 'Cross-user delete blocked');

  // Enable monitoring on 2 journeys, then toggle 1 off
  await store.journeys.updateMonitoringForUser(userAId, createdJourneyIds[0], true, 30, isoAt(2000));
  await store.journeys.updateMonitoringForUser(userAId, createdJourneyIds[1], true, 30, isoAt(2010));
  const monitoredNow = await store.journeys.listActiveMonitored(isoAt(2020));
  assert.equal(monitoredNow.length, 2);

  await store.journeys.updateMonitoringForUser(userAId, createdJourneyIds[0], false, 30, isoAt(2030));
  const monitoredAfterDisable = await store.journeys.listActiveMonitored(isoAt(2040));
  assert.equal(monitoredAfterDisable.length, 1);
  assert.equal(monitoredAfterDisable[0].id, createdJourneyIds[1]);

  await store.journeys.updateAssessmentForUser(userAId, createdJourneyIds[1], {
    distanceKm: 215,
    durationMin: 210,
    routeGeometryJson: '[[28.61,77.21],[27.5,77.6],[27.17,78.01]]',
    lastRiskScore: 68,
    lastRiskCategory: 'High',
    lastConfidenceScore: 91,
    lastAssessmentJson: JSON.stringify({ risk_score: 68, segments: [] }),
    lastCheckedAtIso: isoAt(2100),
    updatedAtIso: isoAt(2100),
  });
  const updatedJ1 = await store.journeys.getByIdForUser(userAId, createdJourneyIds[1]);
  assert.equal(updatedJ1?.last_risk_score, 68);
  assert.equal(updatedJ1?.distance_km, 215);

  // 7. Assessments create & pagination/order + cross-user isolation
  for (let i = 0; i < 6; i++) {
    await store.assessments.create({
      id: crypto.randomUUID(),
      journeyId: createdJourneyIds[1],
      userId: userAId,
      departureIso: isoAt(3_600_000),
      riskScore: 40 + i,
      riskCategory: 'Moderate',
      confidenceScore: 80 + i,
      assessmentStatus: 'complete',
      dataStatus: 'Forecast',
      assessmentJson: JSON.stringify({ step: i }),
      createdAtIso: isoAt(3000 + i * 10),
    });
  }
  const historyLimited = await store.assessments.listByJourneyForUser(userAId, createdJourneyIds[1], 4);
  assert.equal(historyLimited.length, 4);
  assert.equal(historyLimited[0].risk_score, 45, 'Assessments ordered newest first');
  assert.equal((await store.assessments.listByJourneyForUser(userBId, createdJourneyIds[1], 10)).length, 0);

  // 8. Alerts deduplication (concurrent + sentinel filtering) + markReadForUser + cross-user isolation
  const dedupeAlerts = await Promise.all([
    store.alerts.createDeduplicated({
      id: crypto.randomUUID(),
      userId: userAId,
      journeyId: createdJourneyIds[1],
      alertType: 'Risk Escalation',
      journeyTitle: 'NH-44 Run 1',
      triggeringCondition: 'Visibility dropped below 200m',
      sourceTimestamp: isoAt(4000),
      dedupeKey: 'race-dedupe-key',
      deliveryChannel: 'in_app',
      createdAtIso: isoAt(4000),
    }),
    store.alerts.createDeduplicated({
      id: crypto.randomUUID(),
      userId: userAId,
      journeyId: createdJourneyIds[1],
      alertType: 'Risk Escalation',
      journeyTitle: 'NH-44 Run 1',
      triggeringCondition: 'Visibility dropped below 200m',
      sourceTimestamp: isoAt(4000),
      dedupeKey: 'race-dedupe-key',
      deliveryChannel: 'in_app',
      createdAtIso: isoAt(4001),
    }),
  ]);
  assert.equal(dedupeAlerts.filter(Boolean).length, 1, 'Only 1 alert created for duplicate dedupeKey');

  const extraAlertIds = [];
  for (let i = 0; i < 4; i++) {
    const aid = crypto.randomUUID();
    extraAlertIds.push(aid);
    await store.alerts.createDeduplicated({
      id: aid,
      userId: userAId,
      journeyId: i % 2 === 0 ? createdJourneyIds[1] : createdJourneyIds[2],
      alertType: 'Threshold Alert',
      journeyTitle: `NH-44 Run ${i}`,
      triggeringCondition: `Alert ${i}`,
      sourceTimestamp: isoAt(4100 + i),
      dedupeKey: `alert-key-${i}`,
      deliveryChannel: 'in_app',
      createdAtIso: isoAt(4100 + i * 10),
    });
  }

  const allUserAlerts = await store.alerts.listByUser(userAId, 50);
  assert.equal(allUserAlerts.length, 5, 'listByUser must return 5 real alerts and skip dedupe sentinels');
  assert.ok(allUserAlerts.every((a) => Boolean(a.id && a.alert_type)));

  const journey1Alerts = await store.alerts.listByJourneyForUser(userAId, createdJourneyIds[1]);
  assert.equal(journey1Alerts.length, 3);

  assert.equal(await store.alerts.markReadForUser(userBId, extraAlertIds[3]), false, 'Cross-user alert markRead blocked');
  assert.equal(await store.alerts.markReadForUser(userAId, extraAlertIds[3]), true);
  const reloadedAlerts = await store.alerts.listByUser(userAId, 50);
  assert.equal(reloadedAlerts.find((a) => a.id === extraAlertIds[3])?.is_read, 1);

  // 9. Hazards create, listActive (excludes expired), deleteForUser ownership
  const activeHazIds = [];
  for (let i = 0; i < 4; i++) {
    const h = await store.hazards.create({
      id: crypto.randomUUID(),
      userId: userAId,
      category: 'Dense Fog',
      severity: 'high',
      description: `Zero visibility stretch ${i}`,
      latitude: 28.4 + i * 0.05,
      longitude: 77.3,
      locationLabel: `KM ${10 + i}`,
      reportedAtIso: isoAt(5000 + i * 10),
      expiresAtIso: isoAt(10_000_000),
    });
    activeHazIds.push(h.id);
  }
  await store.hazards.create({
    id: crypto.randomUUID(),
    userId: userAId,
    category: 'Roadwork',
    severity: 'low',
    description: 'Expired hazard entry',
    latitude: 28.5,
    longitude: 77.4,
    locationLabel: 'Expired',
    reportedAtIso: isoAt(100),
    expiresAtIso: isoAt(4000),
  });

  const activeHazards = await store.hazards.listActive(isoAt(6000), 100);
  assert.equal(activeHazards.length, 4);
  assert.equal(await store.hazards.deleteForUser(userBId, activeHazIds[0]), false, 'Cross-user hazard delete blocked');
  assert.equal(await store.hazards.deleteForUser(userAId, activeHazIds[0]), true);
  assert.equal((await store.hazards.listActive(isoAt(6000), 100)).length, 3);

  // Delete journey + user cleanup
  assert.equal(await store.journeys.deleteForUser(userAId, createdJourneyIds[4]), true);
  assert.equal((await store.journeys.listByUser(userAId)).length, 4);
  assert.equal(await store.users.deleteUser(userAId), true);
  assert.equal(await store.users.findByEmail('aarav@example.in'), null);
}

async function testDynamoConcurrencyAndNoScan() {
  console.log('2. Testing DynamoDB concurrent duplicate registration, OTP races, pagination & zero-scan guarantee...');
  const mockClient = new InMemoryDynamoDocClient(TEST_TABLES, 2);
  const store = createDynamoDataStore(TEST_TABLES, mockClient);
  const pwHash = await hashPassword('SafePass@123');
  const nowIso = new Date().toISOString();

  // Concurrent registration race with same email
  const results = await Promise.allSettled([
    store.users.createUser({
      id: crypto.randomUUID(),
      fullName: 'Race One',
      email: 'race@example.in',
      passwordHash: pwHash,
      phone: null,
      preferredLanguage: 'en',
      nowIso,
    }),
    store.users.createUser({
      id: crypto.randomUUID(),
      fullName: 'Race Two',
      email: 'RACE@EXAMPLE.IN',
      passwordHash: pwHash,
      phone: null,
      preferredLanguage: 'en',
      nowIso,
    }),
  ]);
  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0].reason instanceof DuplicateEmailError);

  // Concurrent OTP consumption race
  const raceUser = fulfilled[0].value;
  const otp = await store.otps.issueOtp({
    id: crypto.randomUUID(),
    userId: raceUser.id,
    email: raceUser.email,
    otpHash: hashOtp('654321', raceUser.id, 'email_verification'),
    purpose: 'email_verification',
    expiresAtIso: new Date(Date.now() + 600_000).toISOString(),
    maxAttempts: 5,
    requestIp: '127.0.0.1',
    createdAtIso: nowIso,
  });
  const consumeRace = await Promise.all([
    store.otps.consumeOtp(otp, new Date().toISOString()),
    store.otps.consumeOtp(otp, new Date().toISOString()),
  ]);
  assert.equal(consumeRace.filter(Boolean).length, 1, 'OTP can only be consumed by 1 concurrent caller');

  // Assert ScanCommand was never called
  assert.equal(mockClient.commandLog.includes('ScanCommand'), false, 'ScanCommand must never be used');
}

async function testExpressEndToEndWithDynamoStore() {
  console.log('3. Testing Express API routes + monitoring end-to-end backed by DynamoDB repository...');
  const mockClient = new InMemoryDynamoDocClient(TEST_TABLES, 2);
  const dynamoStore = createDynamoDataStore(TEST_TABLES, mockClient);
  const sentEmails = [];

  const fakeEmailProvider = {
    name: 'TestResendMock',
    isConfigured: () => true,
    async sendVerificationOtp(p) {
      sentEmails.push({ type: 'verify', to: p.to, code: p.code });
    },
    async sendPasswordResetOtp(p) {
      sentEmails.push({ type: 'reset', to: p.to, code: p.code });
    },
  };

  await withEnv(
    {
      NODE_ENV: 'development',
      DATA_STORE: 'dynamodb',
      AWS_REGION: 'ap-south-1',
      AWS_DYNAMODB_USERS_TABLE: TEST_TABLES.usersTable,
      AWS_DYNAMODB_EMAIL_LOOKUP_TABLE: TEST_TABLES.emailLookupTable,
      AWS_DYNAMODB_OTPS_TABLE: TEST_TABLES.otpsTable,
      AWS_DYNAMODB_JOURNEYS_TABLE: TEST_TABLES.journeysTable,
      AWS_DYNAMODB_ASSESSMENTS_TABLE: TEST_TABLES.assessmentsTable,
      AWS_DYNAMODB_ALERTS_TABLE: TEST_TABLES.alertsTable,
      AWS_DYNAMODB_HAZARDS_TABLE: TEST_TABLES.hazardsTable,
    },
    async () => {
      setDataStoreForTests(dynamoStore);
      const app = await createKohraApp({ mountVite: false, emailProvider: fakeEmailProvider });
      const srv = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const baseUrl = `http://127.0.0.1:${srv.address().port}`;

      try {
        // Register & verify OTP
        const regRes = await fetch(`${baseUrl}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fullName: 'Vikram Singh',
            email: 'vikram@example.in',
            password: 'FogSafe@123',
            confirmPassword: 'FogSafe@123',
            privacyConsent: true,
            preferredLanguage: 'hi',
          }),
        });
        assert.equal(regRes.status, 201);
        const verifyCode = sentEmails.find((e) => e.type === 'verify')?.code;
        assert.ok(verifyCode);

        const verRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'vikram@example.in', code: verifyCode }),
        });
        assert.equal(verRes.status, 200);
        const verBody = await verRes.json();
        const oldToken = verBody.token;
        assert.ok(oldToken);

        // Forgot password -> Reset password -> Old session revoked
        const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'vikram@example.in' }),
        });
        assert.equal(forgotRes.status, 200);
        const resetCode = sentEmails.find((e) => e.type === 'reset')?.code;
        assert.ok(resetCode);

        const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: 'vikram@example.in',
            code: resetCode,
            newPassword: 'FogSafe@456',
            confirmPassword: 'FogSafe@456',
          }),
        });
        assert.equal(resetRes.status, 200);

        const revokedCheck = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${oldToken}` },
        });
        assert.equal(revokedCheck.status, 401);

        // Re-login with new password
        const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'vikram@example.in', password: 'FogSafe@456' }),
        });
        assert.equal(loginRes.status, 200);
        const { token, user } = await loginRes.json();

        // Hazards CRUD
        const hazCreateRes = await fetch(`${baseUrl}/api/hazards`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            category: 'Dense Fog',
            severity: 'high',
            description: 'Dense fog near Yamuna Expressway toll',
            latitude: 28.45,
            longitude: 77.52,
            locationLabel: 'Jewar Toll',
          }),
        });
        assert.equal(hazCreateRes.status, 201);
        const hazListRes = await fetch(`${baseUrl}/api/hazards`);
        const hazList = await hazListRes.json();
        assert.equal(hazList.hazards.length, 1);

        // Seed a journey + trigger monitoring check
        const journey = await dynamoStore.journeys.create({
          id: crypto.randomUUID(),
          userId: user.id,
          title: 'Delhi to Agra Express',
          originLabel: 'Delhi',
          originLat: 28.61,
          originLon: 77.21,
          destinationLabel: 'Agra',
          destinationLat: 27.17,
          destinationLon: 78.01,
          travelMode: 'car',
          departureIso: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
          distanceKm: 210,
          durationMin: 200,
          routeGeometryJson: '[[28.61,77.21],[27.17,78.01]]',
          routeProvider: 'OSRM',
          lastRiskScore: 30,
          lastRiskCategory: 'Moderate',
          lastConfidenceScore: 80,
          lastAssessmentJson: JSON.stringify({
            risk_score: 30,
            segments: [
              {
                segment_index: 0,
                latitude: 28.61,
                longitude: 77.21,
                label: 'Delhi',
                distance_from_start_km: 0,
                estimated_arrival_iso: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
              },
            ],
          }),
          lastCheckedAtIso: new Date().toISOString(),
          createdAtIso: new Date().toISOString(),
          updatedAtIso: new Date().toISOString(),
        });

        await dynamoStore.journeys.updateMonitoringForUser(
          user.id,
          journey.id,
          true,
          60,
          new Date().toISOString(),
        );
        const monitored = await dynamoStore.journeys.listActiveMonitored(new Date().toISOString());
        assert.equal(monitored.length, 1);
        await runMonitorCheckForJourney(monitored[0]);

        const jGetRes = await fetch(`${baseUrl}/api/journeys/${journey.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(jGetRes.status, 200);
        assert.equal(mockClient.commandLog.includes('ScanCommand'), false);
      } finally {
        await new Promise((resolve) => srv.close(resolve));
      }
    },
  );
}

async function main() {
  await testConfigurationAndStartupValidation();
  await runRepositoryContractSuite('SQLite (:memory:)', () =>
    createSqliteDataStore(initializeSqliteDatabase(':memory:')),
  );
  await runRepositoryContractSuite('DynamoDB (Mocked AWS SDK v3 + Forced Pagination)', () =>
    createDynamoDataStore(TEST_TABLES, new InMemoryDynamoDocClient(TEST_TABLES, 2)),
  );
  await testDynamoConcurrencyAndNoScan();
  await testExpressEndToEndWithDynamoStore();
  console.log('All Phase 6B SQLite + DynamoDB repository tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
