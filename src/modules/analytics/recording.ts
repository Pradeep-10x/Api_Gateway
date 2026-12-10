/** Fire-and-forget request recording for the gateway hot path. */
import type { Request } from "express";
import type { Route } from "@prisma/client";
import { logger } from "../../config/logger";
import { clientIp } from "../../utils/clientIp";
import { requestLogQueue } from "../../queues";

/** Enqueue a RequestLog write. Never raises into the request path. */
export function recordRequest(
  req: Request,
  route: Route | null,
  opts: { statusCode: number; latencyMs: number; rateLimited: boolean; responseBytes?: number }
): void {
  const consumer = req.consumer ?? req.authUser ?? null;
  const payload = {
    consumerId: consumer?.id ?? null,
    apiKeyId: req.apiKey?.id ?? null,
    routeId: route?.id ?? null,
    method: req.method,
    path: req.originalUrl.split("?", 1)[0].slice(0, 500),
    statusCode: opts.statusCode,
    latencyMs: opts.latencyMs,
    ip: clientIp(req) || null,
    userAgent: req.header("user-agent") ?? "",
    responseBytes: opts.responseBytes ?? 0,
    rateLimited: opts.rateLimited,
    createdAt: new Date().toISOString(),
  };
  // broker down etc. — logging must never break the proxy
  requestLogQueue
    .add("log", payload, { removeOnComplete: 1000, removeOnFail: 1000 })
    .catch((err) => logger.error({ err }, "Failed to enqueue request log"));
}
