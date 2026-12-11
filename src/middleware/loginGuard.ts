import type { RequestHandler } from "express";
import { clientIp } from "../utils/clientIp";
import { checkBlocked } from "../modules/abuse/blocklist";
import { check, SLIDING_WINDOW, retryAfterSeconds } from "../modules/ratelimit/limiter";
import { recordRequest } from "../modules/analytics/recording";

// Bound password checks before bcrypt runs, even between scheduled abuse sweeps.
export const loginGuard: RequestHandler = (req, res, next) => {
  const start = Date.now();
  res.once("finish", () => {
    if (res.statusCode === 401) {
      recordRequest(req, null, { statusCode: 401, latencyMs: Date.now() - start, rateLimited: false });
    }
  });

  async function guard() {
    if (await checkBlocked(req)) {
      res.status(403).json({ detail: "Blocked by abuse detection." });
      return;
    }
    const decision = await check({
      key: "login:" + clientIp(req),
      algorithm: SLIDING_WINDOW,
      limit: 20,
      windowSeconds: 60,
    });
    if (!decision.allowed) {
      res.set("Retry-After", String(retryAfterSeconds(decision)));
      res.status(429).json({ detail: "Too many login attempts." });
      return;
    }
    next();
  }
  void guard().catch(next);
};
