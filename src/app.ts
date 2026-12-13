import { prisma } from "./config/prisma";
import { redis } from "./config/redis";
import { queueConnection } from "./queues";
import path from "path";
import express from "express";
import session from "express-session";
import pinoHttp from "pino-http";
import { env } from "./config/env";
import { logger } from "./config/logger";
import { optionalAuth } from "./middleware/auth";
import { errorHandler } from "./middleware/errorHandler";
import { accountsRouter } from "./modules/accounts/accounts.routes";
import { apikeysRouter } from "./modules/apikeys/apikeys.routes";
import { dashboardRouter } from "./modules/dashboard/dashboard.routes";
import { gatewayRouter } from "./modules/gateway/gateway.routes";

export function createApp() {
  const app = express();

  // Behind a proxy in production: trust X-Forwarded-* for req.secure / ip.
  app.set("trust proxy", process.env.TRUST_PROXY || false);

  app.set("view engine", "ejs");
  app.set("views", path.join(__dirname, "views"));

  app.use(pinoHttp({
    logger,
    redact: [
      "req.headers.authorization", "req.headers['x-api-key']", "req.headers.cookie",
      "res.headers['set-cookie']", "req.url",
    ],
    autoLogging: { ignore: req => req.url === "/healthz" || req.url === "/readyz" },
  }));

  app.use(
    "/dashboard",
    session({
      secret: env.sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: { path: "/dashboard", httpOnly: true, sameSite: "lax", secure: env.isProd, maxAge: 86400_000 },
    })
  );

  app.get(["/healthz", "/healthz/"], (_req, res) => res.json({ status: "ok" }));

  app.get("/readyz", async (_req, res) => {
    const timeout = setTimeout(() => res.status(503).json({ status: "unavailable" }), 2000);
    try {
      if (redis.status !== "ready" || queueConnection.status !== "ready") {
        res.status(503).json({ status: "unavailable" });
        return;
      }
      await Promise.all([prisma.$queryRaw`SELECT 1 FROM gateway_route LIMIT 1`, redis.ping(), queueConnection.ping()]);
      if (!res.headersSent) res.json({ status: "ready" });
    } catch {
      if (!res.headersSent) res.status(503).json({ status: "unavailable" });
    } finally {
      clearTimeout(timeout);
    }
  });

  // Populate req.consumer / req.apiKey from credentials where present.
  app.use(optionalAuth);

  // API (JSON body). The gateway path deliberately uses raw bodies instead.
  app.use("/api/auth", express.json(), accountsRouter);
  app.use("/api", express.json(), apikeysRouter);

  // Server-rendered dashboard (session-authenticated staff).
  app.use("/dashboard", dashboardRouter);
  app.get("/", (_req, res) => res.redirect("/dashboard/"));

  // Reverse proxy — mounted at root so upstream paths live under /gw/...
  app.use(gatewayRouter);

  app.use(errorHandler);
  return app;
}
