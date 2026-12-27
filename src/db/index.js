import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { MIGRATIONS_PG_SQL, SCHEMA_SQL } from './schema.js';
import { getConfig } from '../utils/env.js';

const { Pool } = pg;

export function convertPlaceholdersToPg(sql) {
  let out = '';
  let idx = 0;
  let inSingle = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingle && sql[i + 1] === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === '?' && !inSingle) {
      idx += 1;
      out += `$${idx}`;
      continue;
    }
    out += ch;
  }
  return out;
}

export function shouldUseSsl(connectionString, pgSslEnv) {
  if (pgSslEnv !== undefined && pgSslEnv !== '') {
    return pgSslEnv !== 'false' && pgSslEnv !== '0' && pgSslEnv !== 'disable';
  }
  if (/sslmode=disable/i.test(connectionString)) return false;
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1' && host !== '::1';
  } catch {
    return true;
  }
}

export function isDbBusyError(err) {
  return (
    err?.code === 'SQLITE_BUSY' ||
    err?.code === 'SQLITE_LOCKED' ||
    err?.code === '55P03' ||
    err?.code === '40001' ||
    err?.code === '40P01'
  );
}

export function isUniqueConstraintError(err) {
  return err?.code === '23505' || /UNIQUE constraint failed/i.test(String(err?.message || ''));
}

function createPgExecutor(queryable) {
  return {
    dialect: 'postgres',
    forUpdate: ' FOR UPDATE',
    async get(sql, params = []) {
      const res = await queryable.query(convertPlaceholdersToPg(sql), params);
      return res.rows[0];
    },
    async all(sql, params = []) {
      const res = await queryable.query(convertPlaceholdersToPg(sql), params);
      return res.rows;
    },
    async run(sql, params = []) {
      const res = await queryable.query(convertPlaceholdersToPg(sql), params);
      return { changes: res.rowCount ?? 0 };
    },
    async exec(sql) {
      await queryable.query(sql);
    },
  };
}

export async function openPostgresDatabase(connectionString, { pgSsl } = {}) {
  const ssl = shouldUseSsl(connectionString, pgSsl)
    ? { rejectUnauthorized: false }
    : false;

  const pool = new Pool({
    connectionString,
    ssl,
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  await pool.query(SCHEMA_SQL);
  await pool.query(MIGRATIONS_PG_SQL);

  const base = createPgExecutor(pool);
  return {
    ...base,
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const tx = createPgExecutor(client);
        const result = await fn(tx);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async listTables() {
      const rows = await base.all(
        `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
      );
      return rows.map((r) => r.name);
    },
    async close() {
      await pool.end();
    },
  };
}

function createSqliteExecutor(rawDb) {
  return {
    dialect: 'sqlite',
    forUpdate: '',
    async get(sql, params = []) {
      return rawDb.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return rawDb.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const res = rawDb.prepare(sql).run(...params);
      return { changes: res.changes ?? 0 };
    },
    async exec(sql) {
      rawDb.exec(sql);
    },
  };
}

export async function openSqliteDatabase(dbPath) {
  // Dynamically imported so production Postgres deployments don't need native better-sqlite3.
  const { default: Database } = await import('better-sqlite3');
  const resolved = dbPath === ':memory:' ? ':memory:' : path.resolve(dbPath || getConfig().sqlitePath);
  if (resolved !== ':memory:') {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
  }
  const rawDb = new Database(resolved);
  rawDb.pragma('journal_mode = WAL');
  rawDb.pragma('foreign_keys = ON');
  rawDb.pragma('busy_timeout = 5000');
  rawDb.exec(SCHEMA_SQL);

  // Safe migration for pre-existing local SQLite DB files created before created_at existed
  const cols = rawDb.prepare('PRAGMA table_info(confirmation_tokens)').all();
  if (!cols.some((c) => c.name === 'created_at')) {
    rawDb.exec("ALTER TABLE confirmation_tokens ADD COLUMN created_at TEXT NOT NULL DEFAULT ''");
  }

  const base = createSqliteExecutor(rawDb);
  // Serialize async transactions on SQLite to avoid overlapping BEGIN IMMEDIATE calls
  let txQueue = Promise.resolve();

  return {
    ...base,
    async transaction(fn) {
      let release;
      const prev = txQueue;
      txQueue = new Promise((res) => {
        release = res;
      });
      await prev;
      rawDb.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(base);
        rawDb.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          rawDb.exec('ROLLBACK');
        } catch {
          // ignore rollback errors
        }
        throw err;
      } finally {
        release();
      }
    },
    async listTables() {
      const rows = await base.all(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
      );
      return rows.map((r) => r.name);
    },
    async close() {
      rawDb.close();
    },
  };
}

export async function openDatabase(target = undefined) {
  const cfg = getConfig();
  if (target === ':memory:') {
    return openSqliteDatabase(':memory:');
  }
  if (typeof target === 'string' && /^postgres(ql)?:\/\//i.test(target)) {
    return openPostgresDatabase(target, { pgSsl: cfg.pgSsl });
  }
  if (!target && cfg.databaseUrl) {
    return openPostgresDatabase(cfg.databaseUrl, { pgSsl: cfg.pgSsl });
  }
  return openSqliteDatabase(target || cfg.sqlitePath);
}
