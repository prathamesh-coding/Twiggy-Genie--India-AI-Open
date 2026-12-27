import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  convertPlaceholdersToPg,
  isDbBusyError,
  isUniqueConstraintError,
  openDatabase,
  shouldUseSsl,
} from '../src/db/index.js';
import { seedDatabase } from '../scripts/seed.js';
import { normaliseAllergen, normaliseAllergens } from '../src/shared/allergens.js';

describe('Phase 1: Data, Seeding & Postgres Adapter', () => {
  it('seeds 120 restaurants and 3000 dishes idempotently with paise prices', async () => {
    const db = await openDatabase(':memory:');
    const first = await seedDatabase(db, { writeCityCentres: false });
    assert.equal(first.restaurants, 120);
    assert.equal(first.dishes, 3000);
    assert.equal(first.unknownAllergens.length, 0);
    assert.equal(first.midnightCount, 12);

    const second = await seedDatabase(db, { writeCityCentres: false });
    assert.equal(second.restaurants, 120);
    assert.equal(second.dishes, 3000);

    const d1 = await db.get('SELECT * FROM dishes WHERE id = ?', ['D0001']);
    assert.equal(Number(d1.price_paise), 34300);
    assert.equal(Number.isInteger(Number(d1.price_paise)), true);
    assert.equal(d1.restaurant_id, 'R001');

    const spice0 = Number((await db.get('SELECT COUNT(*) AS c FROM dishes WHERE spice_level = 0')).c);
    assert.ok(spice0 > 0);
    await db.close();
  });

  it('normalises allergen synonyms accurately', () => {
    assert.equal(normaliseAllergen('groundnuts').canonical, 'peanut');
    assert.equal(normaliseAllergen('peanuts').canonical, 'peanut');
    assert.equal(normaliseAllergen('Prawns').canonical, 'shellfish');
    assert.equal(normaliseAllergen('cashew').canonical, 'tree_nut');
    assert.equal(normaliseAllergen('milk').canonical, 'dairy');
    assert.equal(normaliseAllergen('soya').canonical, 'soy');
    assert.deepEqual(normaliseAllergens(['groundnut', 'PEANUTS', 'milk', 'dairy']), [
      'dairy',
      'peanut',
    ]);
  });

  it('enforces partial unique index allowing only one OPEN cart per user', async () => {
    const db = await openDatabase(':memory:');
    await db.run(
      `INSERT INTO users (id, email, password_hash, city, diet, allergens_json, default_budget_paise, created_at)
       VALUES ('u1', 'u1@test.local', 'hash', 'Bengaluru', 'veg', '[]', 100000, '2026-01-01T00:00:00Z')`
    );

    await db.run(
      `INSERT INTO carts (id, user_id, restaurant_id, status, subtotal_paise, updated_at)
       VALUES ('c1', 'u1', NULL, 'OPEN', 0, '2026-01-01T00:00:00Z')`
    );

    await assert.rejects(
      () =>
        db.run(
          `INSERT INTO carts (id, user_id, restaurant_id, status, subtotal_paise, updated_at)
           VALUES ('c2', 'u1', NULL, 'OPEN', 0, '2026-01-01T00:00:00Z')`
        ),
      (err) => isUniqueConstraintError(err)
    );

    await db.run(
      `INSERT INTO carts (id, user_id, restaurant_id, status, subtotal_paise, updated_at)
       VALUES ('c3', 'u1', NULL, 'CHECKED_OUT', 0, '2026-01-01T00:00:00Z')`
    );

    await db.close();
  });

  it('converts SQLite ? placeholders to Postgres $1..$n outside string literals', () => {
    assert.equal(
      convertPlaceholdersToPg("SELECT * FROM users WHERE email = ? AND status = 'what?' AND id = ?"),
      "SELECT * FROM users WHERE email = $1 AND status = 'what?' AND id = $2"
    );
    assert.equal(
      convertPlaceholdersToPg("SELECT 'it''s ?' AS q, id FROM dishes WHERE price_paise <= ?"),
      "SELECT 'it''s ?' AS q, id FROM dishes WHERE price_paise <= $1"
    );
  });

  it('detects remote SSL and Postgres/SQLite error codes properly', () => {
    assert.equal(shouldUseSsl('postgresql://user:pass@ep-cool.us-east-2.aws.neon.tech/neondb'), true);
    assert.equal(shouldUseSsl('postgresql://user:pass@localhost:5432/twiggy'), false);
    assert.equal(shouldUseSsl('postgresql://user:pass@ep-cool.neon.tech/neondb?sslmode=disable'), false);
    assert.equal(shouldUseSsl('postgresql://user:pass@localhost:5432/twiggy', 'true'), true);
    assert.equal(isDbBusyError({ code: '40001' }), true);
    assert.equal(isDbBusyError({ code: 'SQLITE_BUSY' }), true);
    assert.equal(isUniqueConstraintError({ code: '23505' }), true);
  });
});
