import crypto from "crypto";
import type { ApiKey } from "@prisma/client";
import { prisma } from "../../config/prisma";

export const KEY_PREFIX = "gwk"; // gateway key, helps humans recognise a leaked secret
export const PREFIX_LEN = 12;

/** A URL-safe random secret. 32 bytes of entropy. */
export function generateSecret(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * API keys are high-entropy random tokens, so a fast SHA-256 is fine (no need
 * for a slow password hash) and keeps auth lookups cheap.
 */
export function hashKey(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

/**
 * Create a key and return ``{ instance, raw }``. The raw key is only available
 * here — we never persist it, only its hash.
 */
export async function createKey(opts: {
  ownerId: number;
  name: string;
  scopes?: unknown[];
  expiresAt?: Date | null;
}, db: Pick<typeof prisma, "apiKey"> = prisma): Promise<{ instance: ApiKey; raw: string }> {
  const raw = `${KEY_PREFIX}_${generateSecret()}`;
  const instance = await db.apiKey.create({
    data: {
      ownerId: opts.ownerId,
      name: opts.name,
      prefix: raw.slice(0, PREFIX_LEN),
      hashedKey: hashKey(raw),
      scopes: (opts.scopes ?? []) as object,
      expiresAt: opts.expiresAt ?? null,
    },
  });
  return { instance, raw };
}

/** Mirror of Django's ``APIKey.is_valid`` property. */
export function isValid(key: ApiKey): boolean {
  if (!key.isActive || key.revokedAt !== null) return false;
  if (key.expiresAt && key.expiresAt < new Date()) return false;
  return true;
}

export async function revoke(id: number): Promise<void> {
  await prisma.apiKey.update({
    where: { id },
    data: { isActive: false, revokedAt: new Date() },
  });
}

/** Public representation of a key (never includes the secret). */
export function serialize(key: ApiKey) {
  return {
    id: key.id,
    name: key.name,
    prefix: key.prefix,
    scopes: key.scopes,
    is_active: key.isActive,
    created_at: key.createdAt,
    last_used_at: key.lastUsedAt,
    expires_at: key.expiresAt,
  };
}
