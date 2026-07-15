/** Resolve which policies apply to a request and enforce them via the limiter. */
import type { Request } from "express";
import type { RateLimitPolicy, Route } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { TTLCache } from "../../config/cache";
import { clientIp } from "../../utils/clientIp";
import { check, retryAfterSeconds, RateLimitResult } from "./limiter";

export const Scope = {
  CONSUMER: "consumer",
  API_KEY: "api_key",
  IP: "ip",
  ROUTE: "route",
} as const;

const policyCache = new TTLCache<RateLimitPolicy[]>(300_000);
const CACHE_KEY = "active_policies";

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  triggeredPolicy: RateLimitPolicy | null;
  headers: Record<string, string>;
}

export async function getActivePolicies(): Promise<RateLimitPolicy[]> {
  let policies = policyCache.get(CACHE_KEY);
  if (policies === undefined) {
    policies = await prisma.rateLimitPolicy.findMany({ where: { isActive: true } });
    policyCache.set(CACHE_KEY, policies);
  }
  return policies;
}

export function invalidatePolicyCache(): void {
  policyCache.delete(CACHE_KEY);
}

function consumerOf(req: Request): { id: number } | null {
  return req.consumer ?? req.authUser ?? null;
}

/** The value that makes a bucket unique for this policy's scope, or null. */
function identity(policy: RateLimitPolicy, req: Request, route: Route | null): string | null {
  switch (policy.scope) {
    case Scope.CONSUMER: {
      const c = consumerOf(req);
      return c ? String(c.id) : null;
    }
    case Scope.API_KEY:
      return req.apiKey ? String(req.apiKey.id) : null;
    case Scope.IP:
      return clientIp(req) || null;
    case Scope.ROUTE:
      return route ? String(route.id) : null;
    default:
      return null;
  }
}

function applies(policy: RateLimitPolicy, req: Request, route: Route | null): boolean {
  if (policy.routeId && (route === null || route.id !== policy.routeId)) return false;
  if (policy.consumerId) {
    const c = consumerOf(req);
    if (c === null || c.id !== policy.consumerId) return false;
  }
  return true;
}

/**
 * Check every applicable policy. The request is blocked if any policy is
 * exceeded; headers reflect the most-constrained (fewest remaining) policy.
 */
export async function enforce(req: Request, route: Route | null): Promise<RateLimitDecision> {
  const results: Array<{ policy: RateLimitPolicy; result: RateLimitResult }> = [];

  for (const policy of await getActivePolicies()) {
    if (!applies(policy, req, route)) continue;
    const id = identity(policy, req, route);
    if (id === null) continue;
    const key = `rl:${policy.id}:${policy.scope}:${id}`;
    const result = await check({
      key,
      limit: policy.limit,
      windowSeconds: policy.windowSeconds,
      algorithm: policy.algorithm,
      burst: policy.burst,
    });
    results.push({ policy, result });
  }

  if (results.length === 0) {
    return { allowed: true, limit: 0, remaining: 0, retryAfterSeconds: 0, triggeredPolicy: null, headers: {} };
  }

  const blocked = results.filter((r) => !r.result.allowed);
  let chosen: { policy: RateLimitPolicy; result: RateLimitResult };
  if (blocked.length > 0) {
    chosen = blocked.reduce((a, b) => (b.result.retryAfterMs > a.result.retryAfterMs ? b : a));
  } else {
    // Surface the tightest remaining budget on success.
    chosen = results.reduce((a, b) => (b.result.remaining < a.result.remaining ? b : a));
  }

  const allowed = blocked.length === 0;
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(chosen.result.limit),
    "X-RateLimit-Remaining": String(chosen.result.remaining),
    "X-RateLimit-Policy": chosen.policy.name,
  };
  const retryAfter = retryAfterSeconds(chosen.result);
  if (!allowed) {
    headers["Retry-After"] = String(retryAfter);
  }

  return {
    allowed,
    limit: chosen.result.limit,
    remaining: chosen.result.remaining,
    retryAfterSeconds: retryAfter,
    triggeredPolicy: chosen.policy,
    headers,
  };
}
