import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { SCHEMA_SQL } from './schema.js';
import { getConfig } from '../utils/env.js';

let defaultDb = null;

export function openDatabase(dbPath) {
  const resolved = dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath || getConfig().sqlitePath);
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }
  const db = new Database(resolved);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA_SQL);
  return db;
}

export function getDatabase() {
  if (!defaultDb) {
    defaultDb = openDatabase(getConfig().sqlitePath);
  }
  return defaultDb;
}

export function closeDatabase() {
  if (defaultDb) {
    defaultDb.close();
    defaultDb = null;
  }
}

export function runImmediateTransaction(db, fn) {
  const tx = db.transaction(fn);
  return tx.immediate();
}
