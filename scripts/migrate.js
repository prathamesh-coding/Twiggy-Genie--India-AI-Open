import { openDatabase } from '../src/db/index.js';
import { getConfig } from '../src/utils/env.js';
import { logger } from '../src/utils/logger.js';

const cfg = getConfig();
const targetLabel = cfg.databaseUrl ? 'PostgreSQL (DATABASE_URL)' : `SQLite (${cfg.sqlitePath})`;
logger.info(`Running migrations on ${targetLabel}`);
const db = await openDatabase();
const tables = await db.listTables();
await db.close();
logger.success(`Migrations complete (${db.dialect}). Tables (${tables.length}): ${tables.join(', ')}`);
