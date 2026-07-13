import { Router } from "express";
import bcrypt from "bcryptjs";
import { prisma } from "../../config/prisma";
import { issueTokens, issueAccess, issueRefresh, verify } from "./jwt";
import { requireAuth } from "../../middleware/requireAuth";

export const accountsRouter = Router();

// POST /api/auth/token/ — obtain an access + refresh pair from credentials.
accountsRouter.post("/token/", async (req, res) => {
  const { email, password } = req.body ?? {};
  if (!email || !password) {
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
});

// POST /api/auth/token/refresh/ — rotate refresh + mint a fresh access token.
accountsRouter.post("/token/refresh/", (req, res) => {
  const { refresh } = req.body ?? {};
  if (!refresh) {
    res.status(400).json({ detail: "refresh is required." });
    return;
  }
  try {
    const { user_id } = verify(refresh, "refresh");
    res.json({ access: issueAccess(user_id), refresh: issueRefresh(user_id) });
  } catch {
    res.status(401).json({ detail: "Token is invalid or expired" });
  }
});

// POST /api/auth/token/verify/ — validate a token's signature and expiry.
accountsRouter.post("/token/verify/", (req, res) => {
  const { token } = req.body ?? {};
  try {
    verify(token, "access");
    res.json({});
  } catch {
    try {
      verify(token, "refresh");
      res.json({});
    } catch {
      res.status(401).json({ detail: "Token is invalid or expired" });
    }
  }
});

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
