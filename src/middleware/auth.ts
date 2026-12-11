import type { Request, Response, NextFunction } from "express";
import { prisma } from "../config/prisma";
import { hashKey, isValid } from "../modules/apikeys/apikey.service";
import { verify as verifyJwt } from "../modules/accounts/jwt";

/**
 * Populate `req.authUser` / `req.consumer` / `req.apiKey` from credentials, if
 * present. Mirrors Django's authenticator chain: API key first, then JWT.
 *
 * Absent credentials => request continues anonymously (the proxy allows public
 * routes). Present-but-invalid credentials => 401, matching DRF's behaviour.
 */
export async function optionalAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  req.authUser = null;
  req.consumer = null;
  req.apiKey = null;
  req.authVia = null;

  try {
    // --- API key -----------------------------------------------------------
    const rawKey = extractApiKey(req);
    if (rawKey) {
      const key = await prisma.apiKey.findUnique({
        where: { hashedKey: hashKey(rawKey) },
        include: { owner: true },
      });
      if (!key) {
        res.status(401).json({ detail: "Invalid API key." });
        return;
      }
      if (!key.owner.isActive || !isValid(key)) {
        res.status(401).json({ detail: "API key is inactive or expired." });
        return;
      }
      // Best-effort last-used stamp; a direct UPDATE avoids a full save/race.
      prisma.apiKey
        .update({ where: { id: key.id }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);

      const { owner, ...apiKey } = key;
      req.apiKey = apiKey;
      req.authUser = owner;
      req.consumer = owner;
      req.authVia = "api_key";
      next();
      return;
    }

    // --- JWT (Authorization: Bearer <token>) -------------------------------
    const auth = req.header("authorization") ?? "";
    if (auth.toLowerCase().startsWith("bearer ")) {
      const token = auth.slice(7).trim();
      let userId: number;
      try {
        userId = verifyJwt(token, "access").user_id;
      } catch {
        res.status(401).json({ detail: "Invalid or expired token." });
        return;
      }
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user || !user.isActive) {
        res.status(401).json({ detail: "User not found or inactive." });
        return;
      }
      req.authUser = user;
      req.consumer = user;
      req.authVia = "jwt";
    }

    next();
  } catch (err) {
    next(err);
  }
}

function extractApiKey(req: Request): string | null {
  const header = req.header("x-api-key");
  if (header) return header.trim();

  const auth = req.header("authorization");
  if (auth) {
    const parts = auth.split(/\s+/);
    if (parts.length === 2 && parts[0].toLowerCase() === "api-key") {
      return parts[1];
    }
  }
  return null;
}
