import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db/index.js';
import { seedDatabase } from '../scripts/seed.js';
import { normaliseAllergen, normaliseAllergens } from '../src/shared/allergens.js';

describe('Phase 1: Data & Seeding', () => {
  it('seeds 120 restaurants and 3000 dishes idempotently with paise prices', () => {
    const db = openDatabase(':memory:');
    const first = seedDatabase(db, { writeCityCentres: false });
    assert.equal(first.restaurants, 120);
    assert.equal(first.dishes, 3000);
    assert.equal(first.unknownAllergens.length, 0);
    assert.equal(first.midnightCount, 12);

    const second = seedDatabase(db, { writeCityCentres: false });
    assert.equal(second.restaurants, 120);
    assert.equal(second.dishes, 3000);

    const d1 = db.prepare('SELECT * FROM dishes WHERE id = ?').get('D0001');
    assert.equal(d1.price_paise, 34300);
    assert.equal(Number.isInteger(d1.price_paise), true);
    assert.equal(d1.restaurant_id, 'R001');

    const spice0 = db.prepare('SELECT COUNT(*) AS c FROM dishes WHERE spice_level = 0').get().c;
    assert.ok(spice0 > 0);
    db.close();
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

  it('enforces partial unique index allowing only one OPEN cart per user', () => {
    const db = openDatabase(':memory:');
    db.prepare(
      `INSERT INTO users (id, email, password_hash, city, diet, allergens_json, default_budget_paise, created_at)
       VALUES ('u1', 'u1@test.local', 'hash', 'Bengaluru', 'veg', '[]', 100000, '2026-01-01T00:00:00Z')`
    ).run();

    db.prepare(
      `INSERT INTO carts (id, user_id, restaurant_id, status, subtotal_paise, updated_at)
       VALUES ('c1', 'u1', NULL, 'OPEN', 0, '2026-01-01T00:00:00Z')`
    ).run();

    assert.throws(() => {
      db.prepare(
        `INSERT INTO carts (id, user_id, restaurant_id, status, subtotal_paise, updated_at)
         VALUES ('c2', 'u1', NULL, 'OPEN', 0, '2026-01-01T00:00:00Z')`
      ).run();
    }, /UNIQUE constraint failed/);

    // CHECKED_OUT cart alongside OPEN cart is allowed
    db.prepare(
      `INSERT INTO carts (id, user_id, restaurant_id, status, subtotal_paise, updated_at)
       VALUES ('c3', 'u1', NULL, 'CHECKED_OUT', 0, '2026-01-01T00:00:00Z')`
    ).run();

    db.close();
  });
});
