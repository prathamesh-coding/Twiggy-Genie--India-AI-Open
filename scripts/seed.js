import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db/index.js';
import { normaliseAllergens } from '../src/shared/allergens.js';
import { parseOpenHours } from '../src/shared/time.js';
import { getConfig } from '../src/utils/env.js';
import { logger } from '../src/utils/logger.js';

export function computeCityCentres(restaurants) {
  const buckets = new Map();
  for (const r of restaurants) {
    if (!buckets.has(r.city)) {
      buckets.set(r.city, { latSum: 0, lngSum: 0, count: 0 });
    }
    const b = buckets.get(r.city);
    b.latSum += Number(r.lat);
    b.lngSum += Number(r.lng);
    b.count += 1;
  }
  const centres = {};
  for (const city of [...buckets.keys()].sort()) {
    const b = buckets.get(city);
    centres[city] = {
      lat: Number((b.latSum / b.count).toFixed(6)),
      lng: Number((b.lngSum / b.count).toFixed(6)),
    };
  }
  return centres;
}

function buildMultiRowInsert(table, columns, rows, conflictUpdateCols) {
  const tuplePlaceholder = `(${columns.map(() => '?').join(', ')})`;
  const valuesClause = rows.map(() => tuplePlaceholder).join(', ');
  const updates = conflictUpdateCols.map((col) => `${col} = excluded.${col}`).join(', ');
  const sql = `
    INSERT INTO ${table} (${columns.join(', ')})
    VALUES ${valuesClause}
    ON CONFLICT(id) DO UPDATE SET ${updates}
  `;
  const params = [];
  for (const row of rows) {
    for (const col of columns) params.push(row[col]);
  }
  return { sql, params };
}

export async function seedDatabase(
  db,
  {
    dataDir = path.resolve('data'),
    cityCentresPath = path.resolve('src/shared/city-centres.json'),
    writeCityCentres = true,
  } = {}
) {
  const restaurantsRaw = JSON.parse(
    fs.readFileSync(path.join(dataDir, 'restaurants.json'), 'utf8')
  );
  const dishesRaw = JSON.parse(
    fs.readFileSync(path.join(dataDir, 'dishes.json'), 'utf8')
  );

  const unknownAllergens = new Set();
  let midnightCount = 0;
  let badHoursCount = 0;

  const restaurantRows = restaurantsRaw.map((r) => {
    const parsed = parseOpenHours(r.open_hours);
    let openStart = '10:00';
    let openEnd = '23:00';
    if (!parsed) {
      badHoursCount += 1;
      logger.warn(`Invalid open_hours on restaurant ${r.id}: ${r.open_hours}`);
    } else {
      openStart = parsed.openStart;
      openEnd = parsed.openEnd;
      if (parsed.crossesMidnight) {
        midnightCount += 1;
      }
    }
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description || '',
      lat: Number(r.lat),
      lng: Number(r.lng),
      rating: Number(r.rating),
      open_start: openStart,
      open_end: openEnd,
      is_open: r.is_open ? 1 : 0,
      price_band: Number(r.price_band),
    };
  });

  const dishRows = dishesRaw.map((d) => {
    const allergens = normaliseAllergens(d.allergens, {
      onUnknown: (raw) => unknownAllergens.add(raw),
    });
    return {
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly ? 1 : 0,
      spice_level: Number(d.spice_level),
      allergens_json: JSON.stringify(allergens),
      price_paise: Math.round(Number(d.price) * 100),
      prep_minutes: Number(d.prep_minutes),
      rating: Number(d.rating),
    };
  });

  const restCols = [
    'id', 'name', 'city', 'cuisine', 'description', 'lat', 'lng', 'rating',
    'open_start', 'open_end', 'is_open', 'price_band',
  ];
  const dishCols = [
    'id', 'restaurant_id', 'name', 'veg_type', 'jain_friendly', 'spice_level',
    'allergens_json', 'price_paise', 'prep_minutes', 'rating',
  ];

  // Batched multi-row upserts keep remote Postgres (Neon/Supabase) seeding fast (~1-2s).
  const REST_BATCH = 60;
  const DISH_BATCH = 200;

  await db.transaction(async (tx) => {
    for (let i = 0; i < restaurantRows.length; i += REST_BATCH) {
      const chunk = restaurantRows.slice(i, i + REST_BATCH);
      const { sql, params } = buildMultiRowInsert(
        'restaurants',
        restCols,
        chunk,
        restCols.slice(1)
      );
      await tx.run(sql, params);
    }

    for (let i = 0; i < dishRows.length; i += DISH_BATCH) {
      const chunk = dishRows.slice(i, i + DISH_BATCH);
      const { sql, params } = buildMultiRowInsert(
        'dishes',
        dishCols,
        chunk,
        dishCols.slice(1)
      );
      await tx.run(sql, params);
    }
  });

  if (midnightCount > 0) {
    logger.warn(`${midnightCount} restaurant(s) have midnight-crossing opening hours`);
  }
  if (badHoursCount > 0) {
    logger.warn(`${badHoursCount} restaurant(s) had invalid open_hours format`);
  }
  if (unknownAllergens.size > 0) {
    logger.warn(`Unknown allergen values found: ${[...unknownAllergens].join(', ')}`);
  }

  const cityCentres = computeCityCentres(restaurantsRaw);
  if (writeCityCentres) {
    fs.mkdirSync(path.dirname(cityCentresPath), { recursive: true });
    fs.writeFileSync(cityCentresPath, `${JSON.stringify(cityCentres, null, 2)}\n`, 'utf8');
  }

  const restaurantCount = Number((await db.get('SELECT COUNT(*) AS c FROM restaurants')).c);
  const dishCount = Number((await db.get('SELECT COUNT(*) AS c FROM dishes')).c);

  return {
    restaurants: restaurantCount,
    dishes: dishCount,
    midnightCount,
    badHoursCount,
    unknownAllergens: [...unknownAllergens],
    cityCentres,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cfg = getConfig();
  const targetLabel = cfg.databaseUrl ? 'PostgreSQL (DATABASE_URL)' : `SQLite (${cfg.sqlitePath})`;
  logger.info(`Seeding database: ${targetLabel}`);
  const db = await openDatabase();
  const result = await seedDatabase(db);
  await db.close();
  logger.success(
    `Seeded ${result.restaurants} restaurants, ${result.dishes} dishes, ${Object.keys(result.cityCentres).length} city centres (${db.dialect})`
  );
}
