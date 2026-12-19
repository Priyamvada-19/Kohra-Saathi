import { createDynamoClient, createDynamoDataStore, type DynamoDocExecutor, type DynamoTableNames } from './dynamoStore.ts';
import { createSqliteDataStore, getDefaultSqliteDatabase } from './sqliteStore.ts';
import type { DataStore, DataStoreKind } from './types.ts';

function cleanEnvValue(value: string | undefined): string {
  const trimmed = (value || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
  if (!trimmed || trimmed.startsWith('MY_') || trimmed.startsWith('CHANGE_ME')) {
    return '';
  }
  return trimmed;
}

const REQUIRED_DYNAMO_TABLE_ENV_KEYS: Array<{ envKey: string; prop: keyof DynamoTableNames }> = [
  { envKey: 'AWS_DYNAMODB_USERS_TABLE', prop: 'usersTable' },
  { envKey: 'AWS_DYNAMODB_EMAIL_LOOKUP_TABLE', prop: 'emailLookupTable' },
  { envKey: 'AWS_DYNAMODB_OTPS_TABLE', prop: 'otpsTable' },
  { envKey: 'AWS_DYNAMODB_JOURNEYS_TABLE', prop: 'journeysTable' },
  { envKey: 'AWS_DYNAMODB_ASSESSMENTS_TABLE', prop: 'assessmentsTable' },
  { envKey: 'AWS_DYNAMODB_ALERTS_TABLE', prop: 'alertsTable' },
  { envKey: 'AWS_DYNAMODB_HAZARDS_TABLE', prop: 'hazardsTable' },
];

export function getDataStoreMode(env: NodeJS.ProcessEnv = process.env): DataStoreKind {
  const raw = cleanEnvValue(env.DATA_STORE).toLowerCase();
  if (!raw || raw === 'sqlite') {
    return 'sqlite';
  }
  if (raw === 'dynamodb') {
    return 'dynamodb';
  }
  throw new Error(
    `Invalid DATA_STORE="${env.DATA_STORE}". Expected "sqlite" or "dynamodb".`,
  );
}

export function readDynamoTableConfig(env: NodeJS.ProcessEnv = process.env): DynamoTableNames {
  const missing: string[] = [];
  const config = {} as DynamoTableNames;

  for (const { envKey, prop } of REQUIRED_DYNAMO_TABLE_ENV_KEYS) {
    const val = cleanEnvValue(env[envKey]);
    if (!val) {
      missing.push(envKey);
    } else {
      config[prop] = val;
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `DATA_STORE=dynamodb requires all DynamoDB table environment variables to be configured. Missing: ${missing.join(', ')}. Refusing to fall back to SQLite.`,
    );
  }

  return config;
}

export function validateDatabaseConfig(env: NodeJS.ProcessEnv = process.env): {
  mode: DataStoreKind;
  tables?: DynamoTableNames;
  region?: string;
} {
  const mode = getDataStoreMode(env);
  if (mode === 'sqlite') {
    return { mode };
  }
  const tables = readDynamoTableConfig(env);
  const region = cleanEnvValue(env.AWS_REGION) || 'ap-south-1';
  return { mode, tables, region };
}

export function createDataStore(
  env: NodeJS.ProcessEnv = process.env,
  dynamoClientOverride?: DynamoDocExecutor,
): DataStore {
  const cfg = validateDatabaseConfig(env);
  if (cfg.mode === 'sqlite') {
    return createSqliteDataStore(getDefaultSqliteDatabase());
  }
  const client = dynamoClientOverride ?? createDynamoClient(cfg.region);
  return createDynamoDataStore(cfg.tables!, client);
}

let cachedDataStore: DataStore | null = null;
let cachedConfigKey = '';
let testDataStoreOverride: DataStore | null = null;

function buildConfigKey(env: NodeJS.ProcessEnv): string {
  const mode = getDataStoreMode(env);
  if (mode === 'sqlite') return 'sqlite';
  const tables = readDynamoTableConfig(env);
  const region = cleanEnvValue(env.AWS_REGION) || 'ap-south-1';
  return [
    'dynamodb',
    region,
    tables.usersTable,
    tables.emailLookupTable,
    tables.otpsTable,
    tables.journeysTable,
    tables.assessmentsTable,
    tables.alertsTable,
    tables.hazardsTable,
  ].join('|');
}

export function getDataStore(): DataStore {
  if (testDataStoreOverride) {
    return testDataStoreOverride;
  }
  const configKey = buildConfigKey(process.env);
  if (cachedDataStore && cachedConfigKey === configKey) {
    return cachedDataStore;
  }
  cachedDataStore = createDataStore(process.env);
  cachedConfigKey = configKey;
  return cachedDataStore;
}

export function setDataStoreForTests(store: DataStore): void {
  testDataStoreOverride = store;
}

export function resetDataStoreForTests(): void {
  testDataStoreOverride = null;
  cachedDataStore = null;
  cachedConfigKey = '';
}
