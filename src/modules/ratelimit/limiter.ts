/** Redis-backed rate limiter. All algorithms run as atomic Lua scripts. */
import fs from "fs";
import path from "path";
import type { Redis } from "ioredis";
import { redis } from "../../config/redis";

export const TOKEN_BUCKET = "token_bucket";
export const SLIDING_WINDOW = "sliding_window";

const LUA_DIR = path.join(__dirname, "lua");

function load(name: string): string {
  return fs.readFileSync(path.join(LUA_DIR, name), "utf-8");
}

// Register the scripts once on the shared connection.
const client = redis as Redis & {
  tokenBucket(...args: (string | number)[]): Promise<[number, number, number]>;
  slidingWindow(...args: (string | number)[]): Promise<[number, number, number]>;
};

client.defineCommand("tokenBucket", { numberOfKeys: 1, lua: load("token_bucket.lua") });
client.defineCommand("slidingWindow", { numberOfKeys: 1, lua: load("sliding_window.lua") });

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
}

export function retryAfterSeconds(r: RateLimitResult): number {
  if (r.retryAfterMs <= 0) return 0;
  return Math.max(1, Math.ceil(r.retryAfterMs / 1000));
}

export interface CheckOpts {
  key: string;
  limit: number;
  windowSeconds: number;
  algorithm?: string;
  burst?: number | null;
  cost?: number;
}

export async function check(opts: CheckOpts): Promise<RateLimitResult> {
  const { key, limit, windowSeconds, algorithm = TOKEN_BUCKET, burst, cost = 1 } = opts;
  if (algorithm === SLIDING_WINDOW) {
    return sliding(key, limit, windowSeconds);
  }
  return bucket(key, limit, windowSeconds, burst || limit, cost);
}

async function bucket(
  key: string,
  limit: number,
  windowSeconds: number,
  capacity: number,
  cost: number
): Promise<RateLimitResult> {
  const refillRate = limit / windowSeconds;
  const now = Date.now() / 1000;
  const ttl = Math.ceil(capacity / refillRate) + 1;
  const [allowed, remaining, retryMs] = await client.tokenBucket(
    key,
    capacity,
    refillRate,
    now,
    cost,
    ttl
  );
  return { allowed: !!allowed, limit: capacity, remaining, retryAfterMs: retryMs };
}

async function sliding(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  const nowMs = Date.now();
  const windowMs = windowSeconds * 1000;
  const member = `${nowMs}-${Math.random()}`;
  const [allowed, remaining, retryMs] = await client.slidingWindow(
    key,
    nowMs,
    windowMs,
    limit,
    member
  );
  return { allowed: !!allowed, limit, remaining, retryAfterMs: retryMs };
}
