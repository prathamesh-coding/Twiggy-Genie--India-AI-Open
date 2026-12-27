import crypto from 'node:crypto';
import { AppError } from '../shared/errors.js';
import { ERROR_CODES } from '../shared/enums.js';
import { normaliseAllergens } from '../shared/allergens.js';
import { defaultClock } from '../shared/time.js';
import { getConfig } from '../utils/env.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const expected = Buffer.from(hexHash, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export function generateOpaqueToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function formatUser(row) {
  if (!row) return null;
  let allergens = [];
  try {
    allergens = JSON.parse(row.allergens_json || '[]');
  } catch {
    allergens = [];
  }
  return {
    id: row.id,
    email: row.email,
    city: row.city,
    addressText: row.address_text || '',
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    diet: row.diet,
    allergens,
    defaultBudgetPaise: Number(row.default_budget_paise),
    defaultBudgetRupees: Number(row.default_budget_paise) / 100,
    createdAt: row.created_at,
  };
}

export function createAuthService(db, { clock = defaultClock, tokenTtlDays } = {}) {
  const ttlDays = tokenTtlDays ?? getConfig().tokenTtlDays;

  const INSERT_USER_SQL = `
    INSERT INTO users (id, email, password_hash, city, address_text, lat, lng, diet, allergens_json, default_budget_paise, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const INSERT_TOKEN_SQL = `
    INSERT INTO auth_tokens (id, user_id, token_hash, expires_at, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `;

  async function issueToken(exec, userId, { isEval = false } = {}) {
    const now = clock();
    const rawToken = generateOpaqueToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
    await exec.run(INSERT_TOKEN_SQL, [
      `tok_${crypto.randomUUID()}`,
      userId,
      tokenHash,
      expiresAt,
      isEval ? 1 : 0,
      now.toISOString(),
    ]);
    return { token: rawToken, expiresAt };
  }

  async function signup({
    email,
    password,
    city,
    addressText = '',
    lat = null,
    lng = null,
    diet = 'nonveg',
    allergens = [],
    budget = 1000,
  }) {
    const normEmail = String(email).trim().toLowerCase();
    const existing = await db.get('SELECT id FROM users WHERE email = ?', [normEmail]);
    if (existing) {
      throw new AppError(ERROR_CODES.EMAIL_TAKEN, 'An account with this email already exists.', {
        httpStatus: 409,
      });
    }
    const now = clock();
    const userId = `usr_${crypto.randomUUID()}`;
    const normAllergens = normaliseAllergens(allergens);
    const budgetPaise = Math.round(Number(budget) * 100);

    const { token, expiresAt } = await db.transaction(async (tx) => {
      await tx.run(INSERT_USER_SQL, [
        userId,
        normEmail,
        hashPassword(password),
        city,
        addressText,
        lat ?? null,
        lng ?? null,
        diet,
        JSON.stringify(normAllergens),
        budgetPaise,
        now.toISOString(),
      ]);
      return issueToken(tx, userId, { isEval: false });
    });

    const user = formatUser(await db.get('SELECT * FROM users WHERE id = ?', [userId]));
    return { user, token, expiresAt };
  }

  async function login({ email, password }) {
    const normEmail = String(email).trim().toLowerCase();
    const row = await db.get('SELECT * FROM users WHERE email = ?', [normEmail]);
    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new AppError(ERROR_CODES.INVALID_CREDENTIALS, 'Invalid email or password.', {
        httpStatus: 401,
      });
    }
    const { token, expiresAt } = await issueToken(db, row.id, { isEval: false });
    return { user: formatUser(row), token, expiresAt };
  }

  async function createEvalUserAndToken({ diet = 'nonveg', allergens = [], city, budget = 1000 }) {
    const now = clock();
    const id = crypto.randomUUID();
    const userId = `eval_${id}`;
    const email = `eval+${id}@twiggy.local`;
    const normAllergens = normaliseAllergens(allergens);
    const budgetPaise = Math.round(Number(budget) * 100);
    const randomPass = crypto.randomBytes(24).toString('hex');

    const { token, expiresAt } = await db.transaction(async (tx) => {
      await tx.run(INSERT_USER_SQL, [
        userId,
        email,
        hashPassword(randomPass),
        city,
        '',
        null,
        null,
        diet,
        JSON.stringify(normAllergens),
        budgetPaise,
        now.toISOString(),
      ]);
      return issueToken(tx, userId, { isEval: true });
    });

    return { token, expiresAt, userId };
  }

  async function authenticateToken(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const tokenHash = hashToken(rawToken);
    const row = await db.get(
      `SELECT t.id AS token_id, t.expires_at, t.is_eval, u.*
       FROM auth_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`,
      [tokenHash]
    );
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= clock().getTime()) {
      return null;
    }
    return {
      tokenId: row.token_id,
      isEval: Boolean(row.is_eval),
      user: formatUser(row),
    };
  }

  async function revokeToken(rawToken) {
    if (!rawToken) return false;
    const tokenHash = hashToken(rawToken);
    const res = await db.run('DELETE FROM auth_tokens WHERE token_hash = ?', [tokenHash]);
    return res.changes > 0;
  }

  async function updateProfile(userId, patch) {
    const existing = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
    if (!existing) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 'User not found.', { httpStatus: 404 });
    }
    const city = patch.city ?? existing.city;
    const addressText = patch.addressText ?? existing.address_text;
    const lat = patch.lat !== undefined ? patch.lat : existing.lat;
    const lng = patch.lng !== undefined ? patch.lng : existing.lng;
    const diet = patch.diet ?? existing.diet;
    const allergensJson =
      patch.allergens !== undefined
        ? JSON.stringify(normaliseAllergens(patch.allergens))
        : existing.allergens_json;
    const budgetPaise =
      patch.budget !== undefined
        ? Math.round(Number(patch.budget) * 100)
        : Number(existing.default_budget_paise);

    await db.run(
      `UPDATE users
       SET city = ?, address_text = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, default_budget_paise = ?
       WHERE id = ?`,
      [city, addressText, lat, lng, diet, allergensJson, budgetPaise, userId]
    );

    return formatUser(await db.get('SELECT * FROM users WHERE id = ?', [userId]));
  }

  async function getUserById(userId) {
    return formatUser(await db.get('SELECT * FROM users WHERE id = ?', [userId]));
  }

  async function deleteEvalUsers() {
    const rows = await db.all('SELECT DISTINCT user_id FROM auth_tokens WHERE is_eval = 1');
    const evalUserIds = rows.map((r) => r.user_id);
    await db.transaction(async (tx) => {
      await tx.run('DELETE FROM auth_tokens WHERE is_eval = 1');
      for (const uid of evalUserIds) {
        if (uid.startsWith('eval_')) {
          await tx.run('DELETE FROM users WHERE id = ?', [uid]);
        }
      }
    });
    return evalUserIds.length;
  }

  return {
    signup,
    login,
    createEvalUserAndToken,
    authenticateToken,
    revokeToken,
    updateProfile,
    getUserById,
    deleteEvalUsers,
  };
}
