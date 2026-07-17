import { Router, Request, Response, raw } from "express";
import { AxiosError } from "axios";
import * as proxy from "./proxy";
import { HOP_BY_HOP } from "./proxy";
import { enforce } from "../ratelimit/enforcement";
import { checkBlocked } from "../abuse/blocklist";
import { recordRequest } from "../analytics/recording";

// Response headers we must not copy back verbatim: axios already decoded the
// body, so the upstream's encoding/length no longer applies.
const STRIP_RESPONSE_HEADERS = new Set([...HOP_BY_HOP, "content-encoding", "content-length"]);

export const gatewayRouter = Router();

// Never parse the body — the proxy forwards raw bytes.
const rawBody = raw({ type: "*/*", limit: "25mb" });

function captureRaw(req: Request, _res: Response, next: () => void): void {
  req.rawBody = Buffer.isBuffer(req.body) ? req.body : undefined;
  next();
}

async function handleProxy(req: Request, res: Response): Promise<void> {
  const start = process.hrtime.bigint();
  const path = "/" + (req.params[0] ?? "");
  const route = await proxy.matchRoute(path);

  const { rateLimited, responseBytes } = await dispatch(req, res, route, path);

  const latencyMs = Number((process.hrtime.bigint() - start) / 1000000n);
  recordRequest(req, route, {
    statusCode: res.statusCode,
    latencyMs,
    rateLimited,
    responseBytes,
  });
}

/** Returns { rateLimited, responseBytes } and writes the response. */
async function dispatch(
  req: Request,
  res: Response,
  route: proxy.RouteWithService | null,
  fullPath: string
): Promise<{ rateLimited: boolean; responseBytes: number }> {
  if (route === null) {
    res.status(404).json({ detail: "No route matches this path." });
    return { rateLimited: false, responseBytes: 0 };
  }

  if (!proxy.allowsMethod(route, req.method)) {
    res.status(405).json({ detail: `Method ${req.method} not allowed on this route.` });
    return { rateLimited: false, responseBytes: 0 };
  }

  if (route.authRequired && !req.authUser) {
    res.status(401).json({ detail: "Authentication required for this route." });
    return { rateLimited: false, responseBytes: 0 };
  }

  const blocked = await checkBlocked(req);
  if (blocked !== null) {
    res.status(403).json({ detail: "Blocked by abuse detection.", reason: blocked.reason });
    return { rateLimited: false, responseBytes: 0 };
  }

  const decision = await enforce(req, route);
  if (!decision.allowed) {
    res.set(decision.headers);
    res.status(429).json({ detail: "Rate limit exceeded.", retry_after: decision.retryAfterSeconds });
    return { rateLimited: true, responseBytes: 0 };
  }

  try {
    const upstream = await proxy.forward(route, req, fullPath);
    res.status(upstream.status);
    for (const [key, value] of Object.entries(upstream.headers)) {
      if (!STRIP_RESPONSE_HEADERS.has(key.toLowerCase()) && value !== undefined) {
        res.set(key, String(value));
      }
    }
    res.set("X-Gateway-Upstream", route.service.slug);
    res.set(decision.headers);
    const body = Buffer.from(upstream.data);
    res.send(body);
    return { rateLimited: false, responseBytes: body.length };
  } catch (err) {
    const ax = err as AxiosError;
    if (ax.code === "ECONNABORTED" || ax.code === "ETIMEDOUT") {
      res.status(504).json({ detail: "Upstream timed out." });
    } else {
      res.status(502).json({ detail: "Upstream unavailable." });
    }
    return { rateLimited: false, responseBytes: 0 };
  }
}

gatewayRouter.all(/^\/gw(?:\/(.*))?$/, rawBody, captureRaw, (req, res) => {
  void handleProxy(req, res);
});
