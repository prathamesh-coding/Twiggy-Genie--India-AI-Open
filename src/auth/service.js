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
    defaultBudgetPaise: row.default_budget_paise,
    defaultBudgetRupees: row.default_budget_paise / 100,
    createdAt: row.created_at,
  };
}

export function createAuthService(db, { clock = defaultClock, tokenTtlDays } = {}) {
  const ttlDays = tokenTtlDays ?? getConfig().tokenTtlDays;

  const insertUserStmt = db.prepare(`
    INSERT INTO users (id, email, password_hash, city, address_text, lat, lng, diet, allergens_json, default_budget_paise, created_at)
    VALUES (@id, @email, @password_hash, @city, @address_text, @lat, @lng, @diet, @allergens_json, @default_budget_paise, @created_at)
  `);

  const insertTokenStmt = db.prepare(`
    INSERT INTO auth_tokens (id, user_id, token_hash, expires_at, is_eval, created_at)
    VALUES (@id, @user_id, @token_hash, @expires_at, @is_eval, @created_at)
  `);

  function issueToken(userId, { isEval = false } = {}) {
    const now = clock();
    const rawToken = generateOpaqueToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
    insertTokenStmt.run({
      id: `tok_${crypto.randomUUID()}`,
      user_id: userId,
      token_hash: tokenHash,
      expires_at: expiresAt,
      is_eval: isEval ? 1 : 0,
      created_at: now.toISOString(),
    });
    return { token: rawToken, expiresAt };
  }

  function signup({ email, password, city, addressText = '', lat = null, lng = null, diet = 'nonveg', allergens = [], budget = 1000 }) {
    const normEmail = String(email).trim().toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normEmail);
    if (existing) {
      throw new AppError(ERROR_CODES.EMAIL_TAKEN, 'An account with this email already exists.', {
        httpStatus: 409,
      });
    }
    const now = clock();
    const userId = `usr_${crypto.randomUUID()}`;
    const normAllergens = normaliseAllergens(allergens);
    const budgetPaise = Math.round(Number(budget) * 100);

    const tx = db.transaction(() => {
      insertUserStmt.run({
        id: userId,
        email: normEmail,
        password_hash: hashPassword(password),
        city,
        address_text: addressText,
        lat: lat ?? null,
        lng: lng ?? null,
        diet,
        allergens_json: JSON.stringify(normAllergens),
        default_budget_paise: budgetPaise,
        created_at: now.toISOString(),
      });
      return issueToken(userId, { isEval: false });
    });

    const { token, expiresAt } = tx.immediate();
    const user = formatUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
    return { user, token, expiresAt };
  }

  function login({ email, password }) {
    const normEmail = String(email).trim().toLowerCase();
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(normEmail);
    if (!row || !verifyPassword(password, row.password_hash)) {
      throw new AppError(ERROR_CODES.INVALID_CREDENTIALS, 'Invalid email or password.', {
        httpStatus: 401,
      });
    }
    const { token, expiresAt } = issueToken(row.id, { isEval: false });
    return { user: formatUser(row), token, expiresAt };
  }

  function createEvalUserAndToken({ diet = 'nonveg', allergens = [], city, budget = 1000 }) {
    const now = clock();
    const id = crypto.randomUUID();
    const userId = `eval_${id}`;
    const email = `eval+${id}@twiggy.local`;
    const normAllergens = normaliseAllergens(allergens);
    const budgetPaise = Math.round(Number(budget) * 100);
    const randomPass = crypto.randomBytes(24).toString('hex');

    const tx = db.transaction(() => {
      insertUserStmt.run({
        id: userId,
        email,
        password_hash: hashPassword(randomPass),
        city,
        address_text: '',
        lat: null,
        lng: null,
        diet,
        allergens_json: JSON.stringify(normAllergens),
        default_budget_paise: budgetPaise,
        created_at: now.toISOString(),
      });
      return issueToken(userId, { isEval: true });
    });

    const { token, expiresAt } = tx.immediate();
    return { token, expiresAt, userId };
  }

  function authenticateToken(rawToken) {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const tokenHash = hashToken(rawToken);
    const row = db
      .prepare(
        `SELECT t.id AS token_id, t.expires_at, t.is_eval, u.*
         FROM auth_tokens t
         JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = ?`
      )
      .get(tokenHash);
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

  function revokeToken(rawToken) {
    if (!rawToken) return false;
    const tokenHash = hashToken(rawToken);
    const res = db.prepare('DELETE FROM auth_tokens WHERE token_hash = ?').run(tokenHash);
    return res.changes > 0;
  }

  function updateProfile(userId, patch) {
    const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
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
      patch.budget !== undefined ? Math.round(Number(patch.budget) * 100) : existing.default_budget_paise;

    db.prepare(
      `UPDATE users
       SET city = ?, address_text = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, default_budget_paise = ?
       WHERE id = ?`
    ).run(city, addressText, lat, lng, diet, allergensJson, budgetPaise, userId);

    return formatUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
  }

  function getUserById(userId) {
    return formatUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
  }

  function deleteEvalUsers() {
    const evalUserIds = db
      .prepare('SELECT DISTINCT user_id FROM auth_tokens WHERE is_eval = 1')
      .all()
      .map((r) => r.user_id);
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM auth_tokens WHERE is_eval = 1').run();
      for (const uid of evalUserIds) {
        if (uid.startsWith('eval_')) {
          db.prepare('DELETE FROM users WHERE id = ?').run(uid);
        }
      }
    });
    tx.immediate();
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
