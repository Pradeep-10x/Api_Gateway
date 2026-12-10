/**
 * Fast block enforcement backed by Redis, with a Postgres audit trail.
 *
 * Redis is the source of truth on the hot path (one pipelined GET per request);
 * BlockEntry rows give history and let us rehydrate Redis on restart.
 */
import type { Request } from "express";
import type { BlockEntry } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { redis } from "../../config/redis";
import { clientIp } from "../../utils/clientIp";

export const Subject = {
  CONSUMER: "consumer",
  API_KEY: "api_key",
  IP: "ip",
} as const;

export type SubjectType = (typeof Subject)[keyof typeof Subject];

function redisKey(subjectType: string, subjectValue: string): string {
  return `block:${subjectType}:${subjectValue}`;
}

/**
 * Block a subject: write the Redis key (with TTL) and record a BlockEntry.
 * Idempotent — refreshes an existing active block.
 */
export async function block(
  subjectType: SubjectType,
  subjectValue: string | number,
  opts: { reason: string; minutes?: number; ruleId?: number | null }
): Promise<BlockEntry> {
  const { reason, minutes = 15, ruleId = null } = opts;
  const value = String(subjectValue);
  const expiresAt = minutes ? new Date(Date.now() + minutes * 60_000) : null;

  const existing = await prisma.blockEntry.findFirst({
    where: { subjectType, subjectValue: value, isActive: true },
  });
  const entry = existing
    ? await prisma.blockEntry.update({
        where: { id: existing.id },
        data: { reason, ruleId, expiresAt },
      })
    : await prisma.blockEntry.create({
        data: { subjectType, subjectValue: value, reason, ruleId, expiresAt, isActive: true },
      });

  const key = redisKey(subjectType, value);
  if (minutes) {
    await redis.setex(key, minutes * 60, reason);
  } else {
    await redis.set(key, reason);
  }
  return entry;
}

export async function unblock(subjectType: string, subjectValue: string | number): Promise<void> {
  const value = String(subjectValue);
  await redis.del(redisKey(subjectType, value));
  await prisma.blockEntry.updateMany({
    where: { subjectType, subjectValue: value, isActive: true },
    data: { isActive: false },
  });
}

export interface BlockHit {
  subjectType: string;
  subjectValue: string;
  reason: string;
}

/**
 * Return an active block matching this request's consumer/api-key/ip, else
 * null. One pipelined round-trip to Redis.
 */
export async function checkBlocked(req: Request): Promise<BlockHit | null> {
  const candidates: Array<[string, string]> = [];

  const consumer = req.consumer ?? req.authUser ?? null;
  if (consumer) candidates.push([Subject.CONSUMER, String(consumer.id)]);
  if (req.apiKey) candidates.push([Subject.API_KEY, String(req.apiKey.id)]);
  const ip = clientIp(req);
  if (ip) candidates.push([Subject.IP, ip]);

  if (candidates.length === 0) return null;

  const pipe = redis.pipeline();
  for (const [subjectType, value] of candidates) {
    pipe.get(redisKey(subjectType, value));
  }
  const results = await pipe.exec();
  if (!results) throw new Error("Block lookup interrupted");

  for (let i = 0; i < candidates.length; i++) {
    const [error, reason] = results[i];
    if (error) throw error;
    if (reason != null) {
      const [subjectType, subjectValue] = candidates[i];
      return { subjectType, subjectValue, reason: String(reason) };
    }
  }
  return null;
}
