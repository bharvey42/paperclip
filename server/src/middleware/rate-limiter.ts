import type { Request, Response, NextFunction } from "express";

export type RateLimiterOptions = {
  windowMs: number;
  maxRequests: number;
  now?: () => number;
};

export function createRateLimiter(options: RateLimiterOptions) {
  const windowMs = options.windowMs;
  const maxRequests = options.maxRequests;
  const now = options.now ?? Date.now;
  const hitsByIp = new Map<string, number[]>();

  return function rateLimiterMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ) {
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const currentTime = now();
    const cutoff = currentTime - windowMs;
    const existingHits = hitsByIp.get(ip) ?? [];
    const recentHits = existingHits.filter((hit) => hit > cutoff);

    if (recentHits.length >= maxRequests) {
      const oldestHit = recentHits[0] ?? currentTime;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestHit + windowMs - currentTime) / 1000),
      );
      hitsByIp.set(ip, recentHits);
      res.set("Retry-After", String(retryAfterSeconds));
      res.status(429).json({
        error: "Too many requests. Please try again later.",
        retryAfterSeconds,
      });
      return;
    }

    if (recentHits.length === 0) {
      hitsByIp.delete(ip);
    }
    const finalHits = [...recentHits, currentTime];
    hitsByIp.set(ip, finalHits);
    next();
  };
}
