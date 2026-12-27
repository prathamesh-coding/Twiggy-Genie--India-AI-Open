import { openDatabase } from '../src/db/index.js';
import { getConfig } from '../src/utils/env.js';
import { logger } from '../src/utils/logger.js';

const { sqlitePath } = getConfig();
logger.info(`Running SQLite migrations on ${sqlitePath}`);
const db = openDatabase(sqlitePath);
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .map((r) => r.name);
db.close();
logger.success(`Migrations complete. Tables (${tables.length}): ${tables.join(', ')}`);
