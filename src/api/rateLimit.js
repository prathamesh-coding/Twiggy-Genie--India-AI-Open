import { AppError } from '../shared/errors.js';
import { ERROR_CODES } from '../shared/enums.js';

export function createRateLimiter({ maxPerMinute = 60 } = {}) {
  const windowMs = 60 * 1000;
  const buckets = new Map();

  return (req, res, next) => {
    const key = req.auth?.user?.id || req.ip || 'anonymous';
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxPerMinute) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: new AppError(
          ERROR_CODES.RATE_LIMITED,
          `Rate limit exceeded (${maxPerMinute}/min). Retry in ${retryAfterSec}s.`,
          { httpStatus: 429, retryable: true }
        ).toJSON(),
      });
    }
    next();
  };
}
