import crypto from "crypto";
import jwt from "jsonwebtoken";
import { env } from "../../config/env";

// Mirrors djangorestframework-simplejwt: HS256 tokens carrying `user_id` and a
// `token_type` discriminator, signed with the app SECRET_KEY.

interface TokenPayload {
  token_type: "access" | "refresh";
  user_id: number;
  jti: string;
  exp?: number;
}

function sign(userId: number, type: "access" | "refresh", ttlSeconds: number): string {
  const payload: TokenPayload = {
    token_type: type,
    user_id: userId,
    jti: crypto.randomBytes(16).toString("hex"),
  };
  return jwt.sign(payload, env.secretKey, { algorithm: "HS256", expiresIn: ttlSeconds });
}

export function issueTokens(userId: number): { access: string; refresh: string } {
  return {
    access: sign(userId, "access", env.accessTokenTtlMin * 60),
    refresh: sign(userId, "refresh", env.refreshTokenTtlDays * 86400),
  };
}

export function issueAccess(userId: number): string {
  return sign(userId, "access", env.accessTokenTtlMin * 60);
}

export function issueRefresh(userId: number): string {
  return sign(userId, "refresh", env.refreshTokenTtlDays * 86400);
}

export function verify(token: string, expected: "access" | "refresh"): TokenPayload {
  const decoded = jwt.verify(token, env.secretKey, { algorithms: ["HS256"] }) as TokenPayload;
  if (decoded.token_type !== expected) {
    throw new Error(`Expected ${expected} token, got ${decoded.token_type}`);
  }
  return decoded;
}
