/**
 * Sliding-window rate limiter for auth & sensitive endpoints.
 * Keeps zero extra dependency overhead while protecting login/signup/billing routes.
 */
const buckets = new Map();

export function rateLimit({ windowMs = 60_000, max = 30, keyPrefix = 'global' } = {}) {
  return (req, res, next) => {
    const ip = req.ip || req.headers['x-forwarded-for']?.toString().split(',')[0] || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const entry = buckets.get(key) || [];
    const recent = entry.filter((t) => now - t < windowMs);

    if (recent.length >= max) {
      return res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
        retryAfterSec: Math.ceil(windowMs / 1000),
      });
    }

    recent.push(now);
    buckets.set(key, recent);
    if (buckets.size > 5000) {
      // Bound memory footprint in long-running dev instances
      const firstKey = buckets.keys().next().value;
      buckets.delete(firstKey);
    }
    return next();
  };
}
