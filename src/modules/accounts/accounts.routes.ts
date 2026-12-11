import { loginGuard } from "../../middleware/loginGuard";
import { asyncHandler } from "../../middleware/asyncHandler";
import { Router } from "express";
import { redis } from "../../config/redis";
import bcrypt from "bcryptjs";
import { prisma } from "../../config/prisma";
import { issueTokens, verify } from "./jwt";
import { requireAuth } from "../../middleware/requireAuth";

export const accountsRouter = Router();

// POST /api/auth/token/ — obtain an access + refresh pair from credentials.
accountsRouter.post("/token/", loginGuard, asyncHandler(async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== "string" || typeof password !== "string" || !email || !password) {
    res.status(400).json({ detail: "email and password are required." });
    return;
  }
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.isActive || !(await bcrypt.compare(password, user.password))) {
    res.status(401).json({ detail: "No active account found with the given credentials" });
    return;
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastLogin: new Date() } });
  res.json(issueTokens(user.id));
}));

// POST /api/auth/token/refresh/ — rotate refresh + mint a fresh access token.
accountsRouter.post("/token/refresh/", asyncHandler(async (req, res) => {
  const { refresh } = req.body ?? {};
  if (!refresh) {
    res.status(400).json({ detail: "refresh is required." });
    return;
  }
  let payload;
  try {
    payload = verify(refresh, "refresh");
  } catch {
    res.status(401).json({ detail: "Token is invalid or expired" });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: payload.user_id } });
  const expires = payload.exp;
  if (!user?.isActive || !expires || !(await redis.set(`used-refresh:${payload.jti}`, "1", "EXAT", expires, "NX"))) {
    res.status(401).json({ detail: "Token is invalid or expired" });
    return;
  }
  res.json(issueTokens(user.id));
}));

// POST /api/auth/token/verify/ — validate a token's signature and expiry.
accountsRouter.post("/token/verify/", asyncHandler(async (req, res) => {
  const { token } = req.body ?? {};
  let payload;
  try {
    payload = verify(token, "access");
  } catch {
    try {
      payload = verify(token, "refresh");
    } catch {
      res.status(401).json({ detail: "Token is invalid or expired" });
      return;
    }
  }
  const user = await prisma.user.findUnique({ where: { id: payload.user_id } });
  if (!user?.isActive || (payload.token_type === "refresh" && await redis.exists(`used-refresh:${payload.jti}`))) {
    res.status(401).json({ detail: "Token is invalid or expired" });
    return;
  }
  res.json({});
}));

// GET /api/auth/me/ — the authenticated consumer (JWT or API key).
accountsRouter.get("/me/", requireAuth, (req, res) => {
  const apiKey = req.apiKey ?? null;
  const user = req.authUser!;
  res.json({
    id: user.id,
    email: user.email,
    organization: user.organization,
    authenticated_via: apiKey ? "api_key" : "jwt",
    api_key_prefix: apiKey ? apiKey.prefix : null,
  });
});
