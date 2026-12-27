import { AppError } from '../shared/errors.js';
import { ERROR_CODES } from '../shared/enums.js';

export const SESSION_COOKIE_NAME = 'twiggy_session';

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) cookies[name] = decodeURIComponent(val);
  }
  return cookies;
}

export function extractBearerToken(req) {
  const header = req.headers?.authorization || '';
  const match = String(header).match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

export function extractSessionToken(req) {
  const bearer = extractBearerToken(req);
  if (bearer) return bearer;
  const cookies = parseCookies(req.headers?.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

export function requireAuth(authService, { bearerOnly = false } = {}) {
  return async (req, res, next) => {
    try {
      const rawToken = bearerOnly ? extractBearerToken(req) : extractSessionToken(req);
      const session = await authService.authenticateToken(rawToken);
      if (!session) {
        return res.status(401).json({
          error: new AppError(
            ERROR_CODES.UNAUTHORIZED,
            'Missing or invalid bearer token.',
            { httpStatus: 401 }
          ).toJSON(),
        });
      }
      req.auth = session;
      req.bearerToken = rawToken;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function setSessionCookie(res, token, expiresAt) {
  const maxAge = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  );
}
