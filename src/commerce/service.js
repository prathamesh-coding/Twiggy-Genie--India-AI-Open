import crypto from 'node:crypto';
import { AppError } from '../shared/errors.js';
import {
  ALLOWED_TRANSITIONS,
  CANCELLABLE_STATUSES,
  ERROR_CODES,
} from '../shared/enums.js';
import { defaultClock, isRestaurantOpenAt } from '../shared/time.js';
import {
  checkAllergenConflict,
  checkDietConflict,
  checkOneRestaurant,
  sanitiseUntrustedText,
} from '../guardrails/index.js';
import { calculateEtaMinutes, resolveUserPoint } from './eta.js';
import { computeCartHash } from '../confirm/service.js';
import { logger } from '../utils/logger.js';

const CITY_ALIASES = Object.freeze({
  bangalore: 'Bengaluru',
  bombay: 'Mumbai',
  madras: 'Chennai',
  poona: 'Pune',
  'new delhi': 'Delhi',
});

function normaliseCityName(city) {
  const raw = String(city || '').trim();
  return CITY_ALIASES[raw.toLowerCase()] || raw;
}

function parseAllergensJson(json) {
  try {
    const parsed = JSON.parse(json || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function assertTransitionAllowed(fromStatus, toStatus) {
  const allowed = ALLOWED_TRANSITIONS[fromStatus] || [];
  if (!allowed.includes(toStatus)) {
    throw new AppError(
      ERROR_CODES.INVALID_TRANSITION,
      `Transition from ${fromStatus} to ${toStatus} is not allowed.`,
      { httpStatus: 409 }
    );
  }
}

export function createCommerceService(
  db,
  confirmService,
  { clock = defaultClock, cityCentres = undefined, useUtcClock = false } = {}
) {
  async function getUserRow(exec, userId) {
    const user = await exec.get('SELECT * FROM users WHERE id = ?', [userId]);
    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'User not found.', { httpStatus: 401 });
    }
    return {
      ...user,
      allergens: parseAllergensJson(user.allergens_json),
    };
  }

  async function getRestaurantRow(exec, restaurantId) {
    const row = await exec.get('SELECT * FROM restaurants WHERE id = ?', [restaurantId]);
    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Restaurant ${restaurantId} not found.`, {
        httpStatus: 404,
      });
    }
    return row;
  }

  async function getDishRow(exec, dishId) {
    const row = await exec.get('SELECT * FROM dishes WHERE id = ?', [dishId]);
    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Dish ${dishId} not found.`, {
        httpStatus: 404,
      });
    }
    return row;
  }

  function isOpenNow(restaurant) {
    return isRestaurantOpenAt(restaurant, clock(), { useUtc: useUtcClock });
  }

  function evaluateDishSafety(user, dish) {
    const dishAllergens = parseAllergensJson(dish.allergens_json);
    const alg = checkAllergenConflict(user.allergens, dishAllergens);
    const diet = checkDietConflict(user.diet, dish);
    return {
      dishAllergens,
      allergenConflict: !alg.allowed,
      conflictingAllergens: alg.conflictingAllergens,
      dietConflict: !diet.allowed,
      dietReason: diet.reason,
      available: alg.allowed && diet.allowed,
    };
  }

  async function formatCartItems(exec, cartId) {
    const rows = await exec.all(
      `SELECT ci.id, ci.dish_id, ci.quantity, ci.notes,
              d.name, d.veg_type, d.jain_friendly, d.spice_level,
              d.price_paise, d.prep_minutes, d.allergens_json
       FROM cart_items ci
       JOIN dishes d ON d.id = ci.dish_id
       WHERE ci.cart_id = ?
       ORDER BY d.id ASC`,
      [cartId]
    );

    return rows.map((r) => {
      const unitPricePaise = Number(r.price_paise);
      const quantity = Number(r.quantity);
      const lineTotalPaise = unitPricePaise * quantity;
      return {
        id: r.id,
        dishId: r.dish_id,
        name: r.name,
        vegType: r.veg_type,
        jainFriendly: Boolean(r.jain_friendly),
        spiceLevel: Number(r.spice_level),
        quantity,
        unitPricePaise,
        unitPriceRupees: unitPricePaise / 100,
        lineTotalPaise,
        lineTotalRupees: lineTotalPaise / 100,
        prepMinutes: Number(r.prep_minutes),
        notes: r.notes || '',
      };
    });
  }

  async function buildCartSnapshot(exec, userId, cartRow) {
    if (!cartRow) {
      return {
        cartId: null,
        restaurantId: null,
        restaurantName: null,
        status: null,
        items: [],
        subtotalPaise: 0,
        subtotalRupees: 0,
        itemCount: 0,
        estimatedEtaMinutes: null,
      };
    }

    const items = await formatCartItems(exec, cartRow.id);
    const subtotalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);
    const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);
    let restaurant = null;
    let eta = null;
    if (cartRow.restaurant_id) {
      restaurant = await exec.get('SELECT * FROM restaurants WHERE id = ?', [cartRow.restaurant_id]);
      if (restaurant && items.length > 0) {
        const user = await getUserRow(exec, userId);
        const userPoint = resolveUserPoint(user, cityCentres);
        const maxPrep = Math.max(...items.map((i) => i.prepMinutes));
        eta = calculateEtaMinutes({ prepMinutes: maxPrep, restaurant, userPoint });
      }
    }

    return {
      cartId: cartRow.id,
      restaurantId: cartRow.restaurant_id,
      restaurantName: restaurant?.name || null,
      status: cartRow.status,
      items,
      subtotalPaise,
      subtotalRupees: subtotalPaise / 100,
      itemCount,
      estimatedEtaMinutes: eta,
    };
  }

  async function searchRestaurants(userId, filters = {}) {
    const user = await getUserRow(db, userId);
    const targetCity = normaliseCityName(filters.city || user.city);
    const userPoint = resolveUserPoint({ ...user, city: targetCity }, cityCentres);

    const conditions = ['LOWER(city) = LOWER(?)'];
    const params = [targetCity];

    if (!filters.includeClosed) {
      conditions.push('is_open = 1');
    }
    if (filters.cuisine) {
      conditions.push('LOWER(cuisine) LIKE LOWER(?)');
      params.push(`%${filters.cuisine.trim()}%`);
    }
    if (filters.minRating !== undefined) {
      conditions.push('rating >= ?');
      params.push(Number(filters.minRating));
    }

    const rows = await db.all(
      `SELECT * FROM restaurants WHERE ${conditions.join(' AND ')} ORDER BY rating DESC, id ASC`,
      params
    );

    const openRows = filters.includeClosed ? rows : rows.filter((r) => isOpenNow(r));
    if (openRows.length === 0) {
      return { city: targetCity, count: 0, restaurants: [] };
    }

    // Fetch all dishes for matching restaurants in one query to avoid N+1 round-trips on remote Postgres
    const restIds = openRows.map((r) => r.id);
    const placeholders = restIds.map(() => '?').join(', ');
    const allDishes = await db.all(
      `SELECT * FROM dishes WHERE restaurant_id IN (${placeholders})`,
      restIds
    );
    const dishesByRest = new Map();
    for (const d of allDishes) {
      if (!dishesByRest.has(d.restaurant_id)) dishesByRest.set(d.restaurant_id, []);
      dishesByRest.get(d.restaurant_id).push(d);
    }

    const maxPricePaise =
      filters.maxPriceRupees !== undefined ? Math.round(Number(filters.maxPriceRupees) * 100) : null;
    const queryTerm = filters.query ? filters.query.trim().toLowerCase() : null;

    const results = [];
    for (const r of openRows) {
      const openNow = isOpenNow(r);
      const dishes = dishesByRest.get(r.id) || [];
      if (dishes.length === 0) continue;

      const safeDishes = dishes.filter((d) => {
        const safety = evaluateDishSafety(user, d);
        if (!safety.available) return false;
        if (filters.vegOnly && d.veg_type !== 'veg') return false;
        if (maxPricePaise !== null && Number(d.price_paise) > maxPricePaise) return false;
        if (filters.minSpiceLevel !== undefined && Number(d.spice_level) < filters.minSpiceLevel) {
          return false;
        }
        if (queryTerm) {
          const matchesRest =
            r.name.toLowerCase().includes(queryTerm) || r.cuisine.toLowerCase().includes(queryTerm);
          const matchesDish = d.name.toLowerCase().includes(queryTerm);
          if (!matchesRest && !matchesDish) return false;
        }
        return true;
      });

      if (safeDishes.length === 0) continue;

      const avgPrep = Math.round(
        dishes.reduce((sum, d) => sum + Number(d.prep_minutes), 0) / dishes.length
      );
      const estimatedEtaMinutes = calculateEtaMinutes({
        prepMinutes: avgPrep,
        restaurant: r,
        userPoint,
      });

      if (filters.maxEtaMinutes !== undefined && estimatedEtaMinutes > filters.maxEtaMinutes) {
        continue;
      }

      results.push({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        rating: Number(r.rating),
        priceBand: Number(r.price_band),
        isOpen: openNow,
        openHours: `${r.open_start}-${r.open_end}`,
        estimatedEtaMinutes,
        etaIsEstimate: true,
        safeDishCount: safeDishes.length,
        description: sanitiseUntrustedText(r.description, 'restaurant_description'),
      });
    }

    const limit = filters.limit ?? 15;
    const sliced = results.slice(0, limit);
    return {
      city: targetCity,
      count: sliced.length,
      restaurants: sliced,
    };
  }

  async function getMenu(userId, restaurantId, filters = {}) {
    const user = await getUserRow(db, userId);
    const restaurant = await getRestaurantRow(db, restaurantId);
    const openNow = isOpenNow(restaurant);

    const dishes = await db.all(
      'SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, id ASC',
      [restaurant.id]
    );

    const maxPricePaise =
      filters.maxPriceRupees !== undefined ? Math.round(Number(filters.maxPriceRupees) * 100) : null;
    const queryTerm = filters.query ? filters.query.trim().toLowerCase() : null;

    const mapped = [];
    for (const d of dishes) {
      const pricePaise = Number(d.price_paise);
      const spiceLevel = Number(d.spice_level);
      if (filters.vegOnly && d.veg_type !== 'veg') continue;
      if (maxPricePaise !== null && pricePaise > maxPricePaise) continue;
      if (filters.minSpiceLevel !== undefined && spiceLevel < filters.minSpiceLevel) continue;
      if (filters.maxSpiceLevel !== undefined && spiceLevel > filters.maxSpiceLevel) continue;
      if (queryTerm && !d.name.toLowerCase().includes(queryTerm)) continue;

      const safety = evaluateDishSafety(user, d);
      mapped.push({
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: Boolean(d.jain_friendly),
        spiceLevel,
        allergens: safety.dishAllergens,
        priceRupees: pricePaise / 100,
        pricePaise,
        prepMinutes: Number(d.prep_minutes),
        rating: Number(d.rating),
        flags: {
          allergenConflict: safety.allergenConflict,
          conflictingAllergens: safety.conflictingAllergens,
          dietConflict: safety.dietConflict,
          dietReason: safety.dietReason,
          available: safety.available,
        },
      });
    }

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        isOpen: openNow,
        openHours: `${restaurant.open_start}-${restaurant.open_end}`,
        rating: Number(restaurant.rating),
      },
      dishes: mapped,
    };
  }

  async function getOpenCartRow(exec, userId, { lock = false } = {}) {
    return exec.get(
      `SELECT * FROM carts WHERE user_id = ? AND status = 'OPEN'${lock ? exec.forUpdate : ''}`,
      [userId]
    );
  }

  async function viewCart(userId) {
    const cartRow = await getOpenCartRow(db, userId);
    return buildCartSnapshot(db, userId, cartRow);
  }

  async function getCartById(userId, cartId) {
    const row = await db.get('SELECT * FROM carts WHERE id = ? AND user_id = ?', [cartId, userId]);
    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Cart ${cartId} not found.`, {
        httpStatus: 404,
      });
    }
    return buildCartSnapshot(db, userId, row);
  }

  async function recalculateCartSubtotal(exec, cartId) {
    const row = await exec.get(
      `SELECT COALESCE(SUM(d.price_paise * ci.quantity), 0) AS subtotal
       FROM cart_items ci
       JOIN dishes d ON d.id = ci.dish_id
       WHERE ci.cart_id = ?`,
      [cartId]
    );
    const subtotal = Number(row?.subtotal || 0);
    await exec.run('UPDATE carts SET subtotal_paise = ?, updated_at = ? WHERE id = ?', [
      subtotal,
      clock().toISOString(),
      cartId,
    ]);
    return subtotal;
  }

  async function addToCart(userId, { dishId, quantity = 1, notes = '' }) {
    const user = await getUserRow(db, userId);
    const dish = await getDishRow(db, dishId);
    const restaurant = await getRestaurantRow(db, dish.restaurant_id);

    if (!isOpenNow(restaurant)) {
      throw new AppError(
        ERROR_CODES.RESTAURANT_CLOSED,
        `${restaurant.name} is currently closed (${restaurant.open_start}-${restaurant.open_end}).`,
        { httpStatus: 409 }
      );
    }

    const safety = evaluateDishSafety(user, dish);
    if (safety.allergenConflict) {
      throw new AppError(
        ERROR_CODES.ALLERGEN_CONFLICT,
        `${dish.name} contains allergen(s) you avoid: ${safety.conflictingAllergens.join(', ')}.`,
        { httpStatus: 409, details: { conflictingAllergens: safety.conflictingAllergens } }
      );
    }

    if (safety.dietConflict) {
      throw new AppError(
        ERROR_CODES.DIET_CONFLICT,
        `${dish.name} conflicts with your ${user.diet} diet: ${safety.dietReason}`,
        { httpStatus: 409 }
      );
    }

    const updatedCart = await db.transaction(async (tx) => {
      let cart = await getOpenCartRow(tx, userId, { lock: true });
      const nowIso = clock().toISOString();

      if (!cart) {
        const cartId = `crt_${crypto.randomUUID()}`;
        await tx.run(
          `INSERT INTO carts (id, user_id, restaurant_id, status, subtotal_paise, updated_at)
           VALUES (?, ?, ?, 'OPEN', 0, ?)`,
          [cartId, userId, restaurant.id, nowIso]
        );
        cart = await tx.get('SELECT * FROM carts WHERE id = ?', [cartId]);
      } else {
        const oneRest = checkOneRestaurant(cart.restaurant_id, restaurant.id);
        if (!oneRest.allowed) {
          throw new AppError(ERROR_CODES.MIXED_RESTAURANT, oneRest.reason, { httpStatus: 409 });
        }
        if (!cart.restaurant_id) {
          await tx.run('UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?', [
            restaurant.id,
            nowIso,
            cart.id,
          ]);
        }
      }

      const existingItem = await tx.get(
        `SELECT * FROM cart_items WHERE cart_id = ? AND dish_id = ?${tx.forUpdate}`,
        [cart.id, dish.id]
      );

      if (existingItem) {
        const combined = Number(existingItem.quantity) + quantity;
        if (combined > 20) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            'Quantity per dish cannot exceed 20.',
            { httpStatus: 400 }
          );
        }
        await tx.run('UPDATE cart_items SET quantity = ?, notes = ? WHERE id = ?', [
          combined,
          notes || existingItem.notes,
          existingItem.id,
        ]);
      } else {
        await tx.run(
          `INSERT INTO cart_items (id, cart_id, dish_id, quantity, notes)
           VALUES (?, ?, ?, ?, ?)`,
          [`cit_${crypto.randomUUID()}`, cart.id, dish.id, quantity, notes || '']
        );
      }

      await recalculateCartSubtotal(tx, cart.id);
      return tx.get('SELECT * FROM carts WHERE id = ?', [cart.id]);
    });

    return buildCartSnapshot(db, userId, updatedCart);
  }

  async function updateCartItem(userId, dishId, { quantity, notes }) {
    const updatedCart = await db.transaction(async (tx) => {
      const cart = await getOpenCartRow(tx, userId, { lock: true });
      if (!cart) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 'Open cart not found.', { httpStatus: 404 });
      }
      const existing = await tx.get(
        `SELECT * FROM cart_items WHERE cart_id = ? AND dish_id = ?${tx.forUpdate}`,
        [cart.id, dishId]
      );
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Dish ${dishId} is not in the cart.`, {
          httpStatus: 404,
        });
      }

      if (quantity === 0) {
        await tx.run('DELETE FROM cart_items WHERE id = ?', [existing.id]);
        const remaining = Number(
          (await tx.get('SELECT COUNT(*) AS c FROM cart_items WHERE cart_id = ?', [cart.id])).c
        );
        if (remaining === 0) {
          await tx.run(
            'UPDATE carts SET restaurant_id = NULL, subtotal_paise = 0, updated_at = ? WHERE id = ?',
            [clock().toISOString(), cart.id]
          );
        }
      } else {
        await tx.run('UPDATE cart_items SET quantity = ?, notes = ? WHERE id = ?', [
          quantity,
          notes !== undefined ? notes : existing.notes,
          existing.id,
        ]);
      }

      await recalculateCartSubtotal(tx, cart.id);
      return tx.get('SELECT * FROM carts WHERE id = ?', [cart.id]);
    });

    return buildCartSnapshot(db, userId, updatedCart);
  }

  async function clearCart(userId) {
    await db.transaction(async (tx) => {
      const cart = await getOpenCartRow(tx, userId, { lock: true });
      if (!cart) return;
      await tx.run('DELETE FROM cart_items WHERE cart_id = ?', [cart.id]);
      await tx.run(
        "UPDATE carts SET status = 'ABANDONED', subtotal_paise = 0, updated_at = ? WHERE id = ?",
        [clock().toISOString(), cart.id]
      );
    });
    return viewCart(userId);
  }

  async function previewOrder(userId, { cartId } = {}) {
    const user = await getUserRow(db, userId);
    let cart;
    if (cartId) {
      cart = await db.get(
        "SELECT * FROM carts WHERE id = ? AND user_id = ? AND status = 'OPEN'",
        [cartId, userId]
      );
      if (!cart) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Open cart ${cartId} not found.`, {
          httpStatus: 404,
        });
      }
    } else {
      cart = await getOpenCartRow(db, userId);
    }

    if (!cart) {
      throw new AppError(ERROR_CODES.CART_EMPTY, 'Your cart is empty.', { httpStatus: 400 });
    }

    const items = await formatCartItems(db, cart.id);
    if (items.length === 0) {
      throw new AppError(ERROR_CODES.CART_EMPTY, 'Your cart is empty.', { httpStatus: 400 });
    }

    const restaurant = await getRestaurantRow(db, cart.restaurant_id);
    if (!isOpenNow(restaurant)) {
      throw new AppError(
        ERROR_CODES.RESTAURANT_CLOSED,
        `${restaurant.name} is currently closed (${restaurant.open_start}-${restaurant.open_end}).`,
        { httpStatus: 409 }
      );
    }

    for (const item of items) {
      const dish = await getDishRow(db, item.dishId);
      const safety = evaluateDishSafety(user, dish);
      if (safety.allergenConflict) {
        throw new AppError(
          ERROR_CODES.ALLERGEN_CONFLICT,
          `${dish.name} contains allergen(s): ${safety.conflictingAllergens.join(', ')}.`,
          { httpStatus: 409 }
        );
      }
      if (safety.dietConflict) {
        throw new AppError(ERROR_CODES.DIET_CONFLICT, `${dish.name}: ${safety.dietReason}`, {
          httpStatus: 409,
        });
      }
    }

    const totalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);
    const maxPrep = Math.max(...items.map((i) => i.prepMinutes));
    const userPoint = resolveUserPoint(user, cityCentres);
    const etaMinutes = calculateEtaMinutes({ prepMinutes: maxPrep, restaurant, userPoint });

    await db.run('UPDATE carts SET subtotal_paise = ?, updated_at = ? WHERE id = ?', [
      totalPaise,
      clock().toISOString(),
      cart.id,
    ]);

    const confirmation = await confirmService.createConfirmation({
      userId,
      cartId: cart.id,
      items,
      totalPaise,
      etaMinutes,
    });

    const thresholdRupees = confirmation.secondConfirmationThresholdPaise / 100;
    const message = confirmation.requiresSecondConfirmation
      ? `Order total is Rs ${(totalPaise / 100).toFixed(2)}, which exceeds Rs ${thresholdRupees.toFixed(0)}. Please ask the user for explicit second confirmation before placing the order.`
      : `Preview ready for Rs ${(totalPaise / 100).toFixed(2)} with ETA ${etaMinutes} min. Ask the user to confirm before calling place_order.`;

    return {
      confirmationId: confirmation.confirmationId,
      cartId: cart.id,
      restaurantId: restaurant.id,
      restaurantName: restaurant.name,
      items,
      totalPaise,
      totalRupees: totalPaise / 100,
      etaMinutes,
      expiresAt: confirmation.expiresAt,
      requiresSecondConfirmation: confirmation.requiresSecondConfirmation,
      secondConfirmationThresholdRupees: thresholdRupees,
      message,
    };
  }

  async function placeOrder(userId, { confirmationId, secondConfirmation = false }) {
    const user = await getUserRow(db, userId);

    return db.transaction(async (tx) => {
      const cart = await getOpenCartRow(tx, userId, { lock: true });
      const items = cart ? await formatCartItems(tx, cart.id) : [];
      const totalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);

      // 1. Validate confirmation token with row lock (FOR UPDATE on Postgres / BEGIN IMMEDIATE on SQLite)
      const token = await confirmService.validateTokenInTx(tx, {
        confirmationId,
        userId,
        currentCart: cart,
        currentItems: items,
        currentTotalPaise: totalPaise,
        secondConfirmation,
      });

      // 2. Verify restaurant is open at placement time
      const restaurant = await getRestaurantRow(tx, cart.restaurant_id);
      if (!isOpenNow(restaurant)) {
        throw new AppError(
          ERROR_CODES.RESTAURANT_CLOSED,
          `${restaurant.name} is currently closed (${restaurant.open_start}-${restaurant.open_end}).`,
          { httpStatus: 409 }
        );
      }

      // 3. Re-verify allergens and diet at placement time
      for (const item of items) {
        const dish = await getDishRow(tx, item.dishId);
        const safety = evaluateDishSafety(user, dish);
        if (safety.allergenConflict) {
          throw new AppError(
            ERROR_CODES.ALLERGEN_CONFLICT,
            `${dish.name} contains allergen(s): ${safety.conflictingAllergens.join(', ')}.`,
            { httpStatus: 409 }
          );
        }
        if (safety.dietConflict) {
          throw new AppError(ERROR_CODES.DIET_CONFLICT, `${dish.name}: ${safety.dietReason}`, {
            httpStatus: 409,
          });
        }
      }

      // 4. Insert order, items, initial event, consume token, close cart
      const now = clock();
      const nowIso = now.toISOString();
      const maxPrep = Math.max(...items.map((i) => i.prepMinutes));
      const userPoint = resolveUserPoint(user, cityCentres);
      const etaMinutes =
        Number(token.eta_minutes) ||
        calculateEtaMinutes({ prepMinutes: maxPrep, restaurant, userPoint });
      const estimatedDeliveryAt = new Date(now.getTime() + etaMinutes * 60 * 1000).toISOString();
      const orderId = `ord_${crypto.randomUUID()}`;

      await tx.run(
        `INSERT INTO orders (id, user_id, restaurant_id, status, total_paise, eta_minutes, placed_at, estimated_delivery_at, updated_at)
         VALUES (?, ?, ?, 'PLACED', ?, ?, ?, ?, ?)`,
        [orderId, userId, restaurant.id, totalPaise, etaMinutes, nowIso, estimatedDeliveryAt, nowIso]
      );

      for (const item of items) {
        await tx.run(
          `INSERT INTO order_items (id, order_id, dish_id, dish_name_snapshot, unit_price_paise, quantity)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            `oit_${crypto.randomUUID()}`,
            orderId,
            item.dishId,
            item.name,
            item.unitPricePaise,
            item.quantity,
          ]
        );
      }

      await tx.run(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, created_at)
         VALUES (?, ?, NULL, 'PLACED', 'user', ?)`,
        [`evt_${crypto.randomUUID()}`, orderId, nowIso]
      );

      await confirmService.consumeTokenInTx(tx, confirmationId, userId, orderId);

      await tx.run(
        "UPDATE carts SET status = 'CHECKED_OUT', subtotal_paise = ?, updated_at = ? WHERE id = ?",
        [totalPaise, nowIso, cart.id]
      );

      return {
        orderId,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        status: 'PLACED',
        totalPaise,
        totalRupees: totalPaise / 100,
        etaMinutes,
        placedAt: nowIso,
        estimatedDeliveryAt,
      };
    });
  }

  async function formatOrder(exec, row) {
    const restaurant = await exec.get('SELECT name FROM restaurants WHERE id = ?', [row.restaurant_id]);
    const itemsRaw = await exec.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC', [
      row.id,
    ]);
    const items = itemsRaw.map((i) => ({
      dishId: i.dish_id,
      name: i.dish_name_snapshot,
      quantity: Number(i.quantity),
      unitPricePaise: Number(i.unit_price_paise),
      unitPriceRupees: Number(i.unit_price_paise) / 100,
    }));
    const eventsRaw = await exec.all(
      'SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at ASC, id ASC',
      [row.id]
    );
    const events = eventsRaw.map((e) => ({
      id: e.id,
      fromStatus: e.from_status,
      toStatus: e.to_status,
      actor: e.actor,
      createdAt: e.created_at,
    }));

    return {
      orderId: row.id,
      restaurantId: row.restaurant_id,
      restaurantName: restaurant?.name || row.restaurant_id,
      status: row.status,
      totalPaise: Number(row.total_paise),
      totalRupees: Number(row.total_paise) / 100,
      etaMinutes: Number(row.eta_minutes),
      placedAt: row.placed_at,
      estimatedDeliveryAt: row.estimated_delivery_at,
      items,
      events,
    };
  }

  async function trackOrder(userId, orderId) {
    const row = await db.get('SELECT * FROM orders WHERE id = ? AND user_id = ?', [orderId, userId]);
    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Order ${orderId} not found.`, {
        httpStatus: 404,
      });
    }
    return formatOrder(db, row);
  }

  async function listOrders(userId, { limit = 20 } = {}) {
    const rows = await db.all(
      'SELECT * FROM orders WHERE user_id = ? ORDER BY placed_at DESC, id DESC LIMIT ?',
      [userId, limit]
    );
    const orders = [];
    for (const row of rows) {
      orders.push(await formatOrder(db, row));
    }
    return orders;
  }

  async function transitionOrderStatus(orderId, toStatus, { actor = 'simulator', userId = null } = {}) {
    const updated = await db.transaction(async (tx) => {
      const row = userId
        ? await tx.get(`SELECT * FROM orders WHERE id = ? AND user_id = ?${tx.forUpdate}`, [
            orderId,
            userId,
          ])
        : await tx.get(`SELECT * FROM orders WHERE id = ?${tx.forUpdate}`, [orderId]);

      if (!row) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Order ${orderId} not found.`, {
          httpStatus: 404,
        });
      }

      assertTransitionAllowed(row.status, toStatus);

      const nowIso = clock().toISOString();
      await tx.run('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?', [
        toStatus,
        nowIso,
        row.id,
      ]);
      await tx.run(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [`evt_${crypto.randomUUID()}`, row.id, row.status, toStatus, actor, nowIso]
      );

      return tx.get('SELECT * FROM orders WHERE id = ?', [row.id]);
    });

    logger.debug(`Order ${updated.id} transitioned to ${updated.status} by ${actor}`);
    return updated;
  }

  async function cancelOrder(userId, orderId) {
    return db.transaction(async (tx) => {
      const row = await tx.get(
        `SELECT * FROM orders WHERE id = ? AND user_id = ?${tx.forUpdate}`,
        [orderId, userId]
      );

      if (!row) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Order ${orderId} not found.`, {
          httpStatus: 404,
        });
      }

      if (!CANCELLABLE_STATUSES.includes(row.status)) {
        throw new AppError(
          ERROR_CODES.ORDER_NOT_CANCELLABLE,
          `Order in status ${row.status} cannot be cancelled.`,
          { httpStatus: 409 }
        );
      }

      const nowIso = clock().toISOString();
      await tx.run("UPDATE orders SET status = 'CANCELLED', updated_at = ? WHERE id = ?", [
        nowIso,
        row.id,
      ]);
      await tx.run(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, created_at)
         VALUES (?, ?, ?, 'CANCELLED', 'user', ?)`,
        [`evt_${crypto.randomUUID()}`, row.id, row.status, nowIso]
      );

      return { orderId: row.id, status: 'CANCELLED' };
    });
  }

  async function getPreferenceSummary(userId) {
    const orders = await listOrders(userId, { limit: 20 });
    if (orders.length === 0) return null;

    const restCounts = new Map();
    const dishCounts = new Map();
    for (const order of orders) {
      if (order.status === 'CANCELLED') continue;
      restCounts.set(order.restaurantName, (restCounts.get(order.restaurantName) || 0) + 1);
      for (const item of order.items) {
        const key = `${item.name} (${order.restaurantName})`;
        dishCounts.set(key, (dishCounts.get(key) || 0) + item.quantity);
      }
    }
    const topRestaurants = [...restCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, count]) => `${name} (${count}x)`);
    const topDishes = [...dishCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, count]) => `${name} (${count}x)`);

    if (topRestaurants.length === 0 && topDishes.length === 0) return null;
    return {
      orderCount: orders.length,
      topRestaurants,
      topDishes,
    };
  }

  async function getActiveConfirmationForCart(userId) {
    const cart = await getOpenCartRow(db, userId);
    if (!cart) return null;
    const items = await formatCartItems(db, cart.id);
    if (items.length === 0) return null;
    const totalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);
    const currentHash = computeCartHash(items, totalPaise);
    const nowIso = clock().toISOString();
    const token = await db.get(
      `SELECT id, total_paise, eta_minutes, requires_second_confirmation, expires_at
       FROM confirmation_tokens
       WHERE user_id = ? AND cart_id = ? AND cart_hash = ? AND consumed_at IS NULL AND expires_at > ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [userId, cart.id, currentHash, nowIso]
    );
    if (!token) return null;
    return {
      confirmationId: token.id,
      totalPaise: Number(token.total_paise),
      etaMinutes: Number(token.eta_minutes),
      requiresSecondConfirmation: Boolean(token.requires_second_confirmation),
      expiresAt: token.expires_at,
    };
  }

  return {
    searchRestaurants,
    getMenu,
    viewCart,
    getCartById,
    addToCart,
    updateCartItem,
    clearCart,
    previewOrder,
    placeOrder,
    trackOrder,
    listOrders,
    cancelOrder,
    transitionOrderStatus,
    getPreferenceSummary,
    getActiveConfirmationForCart,
    isOpenNow,
  };
}
