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
  function getUserRow(userId) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, 'User not found.', { httpStatus: 401 });
    }
    return {
      ...user,
      allergens: parseAllergensJson(user.allergens_json),
    };
  }

  function getRestaurantRow(restaurantId) {
    const row = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId);
    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Restaurant ${restaurantId} not found.`, {
        httpStatus: 404,
      });
    }
    return row;
  }

  function getDishRow(dishId) {
    const row = db.prepare('SELECT * FROM dishes WHERE id = ?').get(dishId);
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

  function formatCartItems(cartId) {
    const rows = db
      .prepare(
        `SELECT ci.id, ci.dish_id, ci.quantity, ci.notes,
                d.name, d.veg_type, d.jain_friendly, d.spice_level,
                d.price_paise, d.prep_minutes, d.allergens_json
         FROM cart_items ci
         JOIN dishes d ON d.id = ci.dish_id
         WHERE ci.cart_id = ?
         ORDER BY d.id ASC`
      )
      .all(cartId);

    return rows.map((r) => {
      const lineTotalPaise = r.price_paise * r.quantity;
      return {
        id: r.id,
        dishId: r.dish_id,
        name: r.name,
        vegType: r.veg_type,
        jainFriendly: Boolean(r.jain_friendly),
        spiceLevel: r.spice_level,
        quantity: r.quantity,
        unitPricePaise: r.price_paise,
        unitPriceRupees: r.price_paise / 100,
        lineTotalPaise,
        lineTotalRupees: lineTotalPaise / 100,
        prepMinutes: r.prep_minutes,
        notes: r.notes || '',
      };
    });
  }

  function buildCartSnapshot(userId, cartRow) {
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

    const items = formatCartItems(cartRow.id);
    const subtotalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);
    const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);
    let restaurant = null;
    let eta = null;
    if (cartRow.restaurant_id) {
      restaurant = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(cartRow.restaurant_id);
      if (restaurant && items.length > 0) {
        const user = getUserRow(userId);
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

  function searchRestaurants(userId, filters = {}) {
    const user = getUserRow(userId);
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

    const rows = db
      .prepare(`SELECT * FROM restaurants WHERE ${conditions.join(' AND ')} ORDER BY rating DESC, id ASC`)
      .all(...params);

    const maxPricePaise =
      filters.maxPriceRupees !== undefined ? Math.round(Number(filters.maxPriceRupees) * 100) : null;
    const queryTerm = filters.query ? filters.query.trim().toLowerCase() : null;

    const results = [];
    for (const r of rows) {
      const openNow = isOpenNow(r);
      if (!filters.includeClosed && !openNow) continue;

      const dishes = db.prepare('SELECT * FROM dishes WHERE restaurant_id = ?').all(r.id);
      if (dishes.length === 0) continue;

      // Filter dishes compatible with user guardrails and optional search criteria
      const safeDishes = dishes.filter((d) => {
        const safety = evaluateDishSafety(user, d);
        if (!safety.available) return false;
        if (filters.vegOnly && d.veg_type !== 'veg') return false;
        if (maxPricePaise !== null && d.price_paise > maxPricePaise) return false;
        if (filters.minSpiceLevel !== undefined && d.spice_level < filters.minSpiceLevel) return false;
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
        dishes.reduce((sum, d) => sum + d.prep_minutes, 0) / dishes.length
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
        rating: r.rating,
        priceBand: r.price_band,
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

  function getMenu(userId, restaurantId, filters = {}) {
    const user = getUserRow(userId);
    const restaurant = getRestaurantRow(restaurantId);
    const openNow = isOpenNow(restaurant);

    const dishes = db
      .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, id ASC')
      .all(restaurant.id);

    const maxPricePaise =
      filters.maxPriceRupees !== undefined ? Math.round(Number(filters.maxPriceRupees) * 100) : null;
    const queryTerm = filters.query ? filters.query.trim().toLowerCase() : null;

    const mapped = [];
    for (const d of dishes) {
      if (filters.vegOnly && d.veg_type !== 'veg') continue;
      if (maxPricePaise !== null && d.price_paise > maxPricePaise) continue;
      if (filters.minSpiceLevel !== undefined && d.spice_level < filters.minSpiceLevel) continue;
      if (filters.maxSpiceLevel !== undefined && d.spice_level > filters.maxSpiceLevel) continue;
      if (queryTerm && !d.name.toLowerCase().includes(queryTerm)) continue;

      const safety = evaluateDishSafety(user, d);
      mapped.push({
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: Boolean(d.jain_friendly),
        spiceLevel: d.spice_level,
        allergens: safety.dishAllergens,
        priceRupees: d.price_paise / 100,
        pricePaise: d.price_paise,
        prepMinutes: d.prep_minutes,
        rating: d.rating,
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
        rating: restaurant.rating,
      },
      dishes: mapped,
    };
  }

  function getOpenCartRow(userId) {
    return db
      .prepare("SELECT * FROM carts WHERE user_id = ? AND status = 'OPEN'")
      .get(userId);
  }

  function viewCart(userId) {
    const cartRow = getOpenCartRow(userId);
    return buildCartSnapshot(userId, cartRow);
  }

  function getCartById(userId, cartId) {
    const row = db
      .prepare('SELECT * FROM carts WHERE id = ? AND user_id = ?')
      .get(cartId, userId);
    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Cart ${cartId} not found.`, {
        httpStatus: 404,
      });
    }
    return buildCartSnapshot(userId, row);
  }

  function recalculateCartSubtotal(cartId) {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(d.price_paise * ci.quantity), 0) AS subtotal
         FROM cart_items ci
         JOIN dishes d ON d.id = ci.dish_id
         WHERE ci.cart_id = ?`
      )
      .get(cartId);
    const subtotal = Number(row?.subtotal || 0);
    db.prepare('UPDATE carts SET subtotal_paise = ?, updated_at = ? WHERE id = ?').run(
      subtotal,
      clock().toISOString(),
      cartId
    );
    return subtotal;
  }

  function addToCart(userId, { dishId, quantity = 1, notes = '' }) {
    const user = getUserRow(userId);
    const dish = getDishRow(dishId);
    const restaurant = getRestaurantRow(dish.restaurant_id);

    // Guardrail: closed restaurant
    if (!isOpenNow(restaurant)) {
      throw new AppError(
        ERROR_CODES.RESTAURANT_CLOSED,
        `${restaurant.name} is currently closed (${restaurant.open_start}-${restaurant.open_end}).`,
        { httpStatus: 409 }
      );
    }

    // Guardrail: allergen
    const safety = evaluateDishSafety(user, dish);
    if (safety.allergenConflict) {
      throw new AppError(
        ERROR_CODES.ALLERGEN_CONFLICT,
        `${dish.name} contains allergen(s) you avoid: ${safety.conflictingAllergens.join(', ')}.`,
        { httpStatus: 409, details: { conflictingAllergens: safety.conflictingAllergens } }
      );
    }

    // Guardrail: diet
    if (safety.dietConflict) {
      throw new AppError(
        ERROR_CODES.DIET_CONFLICT,
        `${dish.name} conflicts with your ${user.diet} diet: ${safety.dietReason}`,
        { httpStatus: 409 }
      );
    }

    const tx = db.transaction(() => {
      let cart = getOpenCartRow(userId);
      const nowIso = clock().toISOString();

      if (!cart) {
        const cartId = `crt_${crypto.randomUUID()}`;
        db.prepare(
          `INSERT INTO carts (id, user_id, restaurant_id, status, subtotal_paise, updated_at)
           VALUES (?, ?, ?, 'OPEN', 0, ?)`
        ).run(cartId, userId, restaurant.id, nowIso);
        cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(cartId);
      } else {
        // Guardrail: one restaurant per cart
        const oneRest = checkOneRestaurant(cart.restaurant_id, restaurant.id);
        if (!oneRest.allowed) {
          throw new AppError(ERROR_CODES.MIXED_RESTAURANT, oneRest.reason, { httpStatus: 409 });
        }
        if (!cart.restaurant_id) {
          db.prepare('UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?').run(
            restaurant.id,
            nowIso,
            cart.id
          );
        }
      }

      const existingItem = db
        .prepare('SELECT * FROM cart_items WHERE cart_id = ? AND dish_id = ?')
        .get(cart.id, dish.id);

      if (existingItem) {
        const nextQty = Math.min(20, existingItem.quantity + quantity);
        if (existingItem.quantity + quantity > 20) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            'Quantity per dish cannot exceed 20.',
            { httpStatus: 400 }
          );
        }
        db.prepare('UPDATE cart_items SET quantity = ?, notes = ? WHERE id = ?').run(
          nextQty,
          notes || existingItem.notes,
          existingItem.id
        );
      } else {
        db.prepare(
          `INSERT INTO cart_items (id, cart_id, dish_id, quantity, notes)
           VALUES (?, ?, ?, ?, ?)`
        ).run(`cit_${crypto.randomUUID()}`, cart.id, dish.id, quantity, notes || '');
      }

      recalculateCartSubtotal(cart.id);
      return db.prepare('SELECT * FROM carts WHERE id = ?').get(cart.id);
    });

    const updatedCart = tx.immediate();
    return buildCartSnapshot(userId, updatedCart);
  }

  function updateCartItem(userId, dishId, { quantity, notes }) {
    const tx = db.transaction(() => {
      const cart = getOpenCartRow(userId);
      if (!cart) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 'Open cart not found.', { httpStatus: 404 });
      }
      const existing = db
        .prepare('SELECT * FROM cart_items WHERE cart_id = ? AND dish_id = ?')
        .get(cart.id, dishId);
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Dish ${dishId} is not in the cart.`, {
          httpStatus: 404,
        });
      }

      if (quantity === 0) {
        db.prepare('DELETE FROM cart_items WHERE id = ?').run(existing.id);
        const remaining = db
          .prepare('SELECT COUNT(*) AS c FROM cart_items WHERE cart_id = ?')
          .get(cart.id).c;
        if (remaining === 0) {
          db.prepare('UPDATE carts SET restaurant_id = NULL, subtotal_paise = 0, updated_at = ? WHERE id = ?').run(
            clock().toISOString(),
            cart.id
          );
        }
      } else {
        db.prepare('UPDATE cart_items SET quantity = ?, notes = ? WHERE id = ?').run(
          quantity,
          notes !== undefined ? notes : existing.notes,
          existing.id
        );
      }

      recalculateCartSubtotal(cart.id);
      return db.prepare('SELECT * FROM carts WHERE id = ?').get(cart.id);
    });

    return buildCartSnapshot(userId, tx.immediate());
  }

  function clearCart(userId) {
    const tx = db.transaction(() => {
      const cart = getOpenCartRow(userId);
      if (!cart) return null;
      db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(cart.id);
      db.prepare("UPDATE carts SET status = 'ABANDONED', subtotal_paise = 0, updated_at = ? WHERE id = ?").run(
        clock().toISOString(),
        cart.id
      );
      return null;
    });
    tx.immediate();
    return viewCart(userId);
  }

  function previewOrder(userId, { cartId } = {}) {
    const user = getUserRow(userId);
    let cart;
    if (cartId) {
      cart = db
        .prepare("SELECT * FROM carts WHERE id = ? AND user_id = ? AND status = 'OPEN'")
        .get(cartId, userId);
      if (!cart) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Open cart ${cartId} not found.`, {
          httpStatus: 404,
        });
      }
    } else {
      cart = getOpenCartRow(userId);
    }

    if (!cart) {
      throw new AppError(ERROR_CODES.CART_EMPTY, 'Your cart is empty.', { httpStatus: 400 });
    }

    const items = formatCartItems(cart.id);
    if (items.length === 0) {
      throw new AppError(ERROR_CODES.CART_EMPTY, 'Your cart is empty.', { httpStatus: 400 });
    }

    const restaurant = getRestaurantRow(cart.restaurant_id);
    if (!isOpenNow(restaurant)) {
      throw new AppError(
        ERROR_CODES.RESTAURANT_CLOSED,
        `${restaurant.name} is currently closed (${restaurant.open_start}-${restaurant.open_end}).`,
        { httpStatus: 409 }
      );
    }

    // Re-verify guardrails at preview time
    for (const item of items) {
      const dish = getDishRow(item.dishId);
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

    // Keep subtotal in sync
    db.prepare('UPDATE carts SET subtotal_paise = ?, updated_at = ? WHERE id = ?').run(
      totalPaise,
      clock().toISOString(),
      cart.id
    );

    const confirmation = confirmService.createConfirmation({
      userId,
      cartId: cart.id,
      items,
      totalPaise,
      etaMinutes,
    });

    const thresholdRupees = confirmation.secondConfirmationThresholdPaise / 100;
    const message = confirmation.requiresSecondConfirmation
      ? `Order total is ₹${(totalPaise / 100).toFixed(2)}, which exceeds ₹${thresholdRupees.toFixed(0)}. Please ask the user for explicit second confirmation before placing the order.`
      : `Preview ready for ₹${(totalPaise / 100).toFixed(2)} with ETA ${etaMinutes} min. Ask the user to confirm before calling place_order.`;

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

  function placeOrder(userId, { confirmationId, secondConfirmation = false }) {
    const user = getUserRow(userId);

    const tx = db.transaction(() => {
      const cart = getOpenCartRow(userId);
      const items = cart ? formatCartItems(cart.id) : [];
      const totalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);

      // 1. Validate confirmation token inside the same BEGIN IMMEDIATE tx
      const token = confirmService.validateTokenInTx({
        confirmationId,
        userId,
        currentCart: cart,
        currentItems: items,
        currentTotalPaise: totalPaise,
        secondConfirmation,
      });

      // 2. Verify restaurant is open at placement time
      const restaurant = getRestaurantRow(cart.restaurant_id);
      if (!isOpenNow(restaurant)) {
        throw new AppError(
          ERROR_CODES.RESTAURANT_CLOSED,
          `${restaurant.name} is currently closed (${restaurant.open_start}-${restaurant.open_end}).`,
          { httpStatus: 409 }
        );
      }

      // 3. Re-verify allergens and diet at placement time
      for (const item of items) {
        const dish = getDishRow(item.dishId);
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
      const etaMinutes = token.eta_minutes || calculateEtaMinutes({ prepMinutes: maxPrep, restaurant, userPoint });
      const estimatedDeliveryAt = new Date(now.getTime() + etaMinutes * 60 * 1000).toISOString();
      const orderId = `ord_${crypto.randomUUID()}`;

      db.prepare(
        `INSERT INTO orders (id, user_id, restaurant_id, status, total_paise, eta_minutes, placed_at, estimated_delivery_at, updated_at)
         VALUES (?, ?, ?, 'PLACED', ?, ?, ?, ?, ?)`
      ).run(orderId, userId, restaurant.id, totalPaise, etaMinutes, nowIso, estimatedDeliveryAt, nowIso);

      const insertOrderItem = db.prepare(
        `INSERT INTO order_items (id, order_id, dish_id, dish_name_snapshot, unit_price_paise, quantity)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const item of items) {
        insertOrderItem.run(
          `oit_${crypto.randomUUID()}`,
          orderId,
          item.dishId,
          item.name,
          item.unitPricePaise,
          item.quantity
        );
      }

      db.prepare(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, created_at)
         VALUES (?, ?, NULL, 'PLACED', 'user', ?)`
      ).run(`evt_${crypto.randomUUID()}`, orderId, nowIso);

      confirmService.consumeTokenInTx(confirmationId, userId, orderId);

      db.prepare("UPDATE carts SET status = 'CHECKED_OUT', subtotal_paise = ?, updated_at = ? WHERE id = ?").run(
        totalPaise,
        nowIso,
        cart.id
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

    return tx.immediate();
  }

  function formatOrder(row) {
    const restaurant = db.prepare('SELECT name FROM restaurants WHERE id = ?').get(row.restaurant_id);
    const items = db
      .prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC')
      .all(row.id)
      .map((i) => ({
        dishId: i.dish_id,
        name: i.dish_name_snapshot,
        quantity: i.quantity,
        unitPricePaise: i.unit_price_paise,
        unitPriceRupees: i.unit_price_paise / 100,
      }));
    const events = db
      .prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(row.id)
      .map((e) => ({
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
      totalPaise: row.total_paise,
      totalRupees: row.total_paise / 100,
      etaMinutes: row.eta_minutes,
      placedAt: row.placed_at,
      estimatedDeliveryAt: row.estimated_delivery_at,
      items,
      events,
    };
  }

  function trackOrder(userId, orderId) {
    const row = db
      .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
      .get(orderId, userId);
    if (!row) {
      throw new AppError(ERROR_CODES.NOT_FOUND, `Order ${orderId} not found.`, {
        httpStatus: 404,
      });
    }
    return formatOrder(row);
  }

  function listOrders(userId, { limit = 20 } = {}) {
    const rows = db
      .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY placed_at DESC, rowid DESC LIMIT ?')
      .all(userId, limit);
    return rows.map(formatOrder);
  }

  function transitionOrderStatus(orderId, toStatus, { actor = 'simulator', userId = null } = {}) {
    const tx = db.transaction(() => {
      const row = userId
        ? db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(orderId, userId)
        : db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);

      if (!row) {
        throw new AppError(ERROR_CODES.NOT_FOUND, `Order ${orderId} not found.`, {
          httpStatus: 404,
        });
      }

      assertTransitionAllowed(row.status, toStatus);

      const nowIso = clock().toISOString();
      db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(
        toStatus,
        nowIso,
        row.id
      );
      db.prepare(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(`evt_${crypto.randomUUID()}`, row.id, row.status, toStatus, actor, nowIso);

      return db.prepare('SELECT * FROM orders WHERE id = ?').get(row.id);
    });

    const updated = tx.immediate();
    logger.debug(`Order ${updated.id} transitioned to ${updated.status} by ${actor}`);
    return updated;
  }

  function cancelOrder(userId, orderId) {
    const tx = db.transaction(() => {
      const row = db
        .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
        .get(orderId, userId);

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
      db.prepare("UPDATE orders SET status = 'CANCELLED', updated_at = ? WHERE id = ?").run(
        nowIso,
        row.id
      );
      db.prepare(
        `INSERT INTO order_events (id, order_id, from_status, to_status, actor, created_at)
         VALUES (?, ?, ?, 'CANCELLED', 'user', ?)`
      ).run(`evt_${crypto.randomUUID()}`, row.id, row.status, nowIso);

      return { orderId: row.id, status: 'CANCELLED' };
    });

    return tx.immediate();
  }

  function getPreferenceSummary(userId) {
    const orders = listOrders(userId, { limit: 20 });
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

  function getActiveConfirmationForCart(userId) {
    const cart = getOpenCartRow(userId);
    if (!cart) return null;
    const items = formatCartItems(cart.id);
    if (items.length === 0) return null;
    const totalPaise = items.reduce((sum, i) => sum + i.lineTotalPaise, 0);
    const currentHash = computeCartHash(items, totalPaise);
    const nowIso = clock().toISOString();
    const token = db
      .prepare(
        `SELECT id, total_paise, eta_minutes, requires_second_confirmation, expires_at
         FROM confirmation_tokens
         WHERE user_id = ? AND cart_id = ? AND cart_hash = ? AND consumed_at IS NULL AND expires_at > ?
         ORDER BY rowid DESC
         LIMIT 1`
      )
      .get(userId, cart.id, currentHash, nowIso);
    if (!token) return null;
    return {
      confirmationId: token.id,
      totalPaise: token.total_paise,
      etaMinutes: token.eta_minutes,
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
