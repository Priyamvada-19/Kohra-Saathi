import type { DatabaseSync } from 'node:sqlite';
import { getDataStoreMode } from './db/index.ts';
import { getDefaultSqliteDatabase, initializeSqliteDatabase } from './db/sqliteStore.ts';

export * from './db/types.ts';
export * from './db/index.ts';
export { createSqliteDataStore, getDefaultSqliteDatabase, initializeSqliteDatabase } from './db/sqliteStore.ts';
export {
  createDynamoClient,
  createDynamoDataStore,
  DYNAMO_INDEXES,
  type DynamoDocExecutor,
  type DynamoTableNames,
} from './db/dynamoStore.ts';

/**
 * Backward-compatible lazy SQLite proxy for existing local SQLite tests.
 * Zero SQLite/filesystem initialization occurs unless a method on `db` is actually accessed
 * while DATA_STORE is sqlite (default).
 */
export const db: DatabaseSync = new Proxy({} as DatabaseSync, {
  get(_target, prop, receiver) {
    if (getDataStoreMode(process.env) === 'dynamodb') {
      throw new Error('Direct SQLite `db` access is disabled when DATA_STORE=dynamodb.');
    }
    const instance = getDefaultSqliteDatabase();
    const value = Reflect.get(instance, prop, instance);
    return typeof value === 'function' ? value.bind(instance) : value;
  },
  set(_target, prop, value) {
    const instance = getDefaultSqliteDatabase();
    return Reflect.set(instance, prop, value, instance);
  },
});
