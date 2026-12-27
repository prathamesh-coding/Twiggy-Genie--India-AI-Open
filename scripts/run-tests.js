import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { logger } from '../src/utils/logger.js';

let failures = 0;

export function assert(condition, label) {
  if (condition) {
    logger.success(`PASS: ${label}`);
  } else {
    logger.error(`FAIL: ${label}`);
    failures += 1;
    process.exitCode = 1;
  }
}

async function main() {
  logger.info('Starting Twiggy Genie verification runner');

  // Basic baseline sanity checks
  assert(typeof assert === 'function', 'Test assertion helper initialized');
  assert(fs.existsSync(path.resolve('data/restaurants.json')), 'Dataset restaurants.json present');
  assert(fs.existsSync(path.resolve('data/dishes.json')), 'Dataset dishes.json present');
  assert(fs.existsSync(path.resolve('data/intents.json')), 'Dataset intents.json present');

  const testsDir = path.resolve('tests');
  const testFiles = fs.existsSync(testsDir)
    ? fs.readdirSync(testsDir).filter((f) => f.endsWith('.test.js')).sort()
    : [];

  if (testFiles.length === 0) {
    logger.info('No unit/integration test files found yet in tests/');
  } else {
    logger.info(`Running ${testFiles.length} test suite(s) via node --test`);
    const result = spawnSync(
      process.execPath,
      ['--test', ...testFiles.map((f) => path.join(testsDir, f))],
      { stdio: 'inherit' }
    );
    if (result.status !== 0) {
      logger.error(`node --test exited with status ${result.status}`);
      failures += 1;
      process.exitCode = result.status || 1;
    } else {
      logger.success(`All ${testFiles.length} test suite(s) passed`);
    }
  }

  if (failures > 0) {
    logger.error(`Verification failed with ${failures} error group(s)`);
    process.exit(1);
  }
  logger.success('Verification complete [OK]');
}

main().catch((err) => {
  logger.error('Unexpected test runner error', err);
  process.exit(1);
});
