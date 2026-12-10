/** Reverse-proxy engine: route resolution + request forwarding. */
import type { Request } from "express";
import type { Route, Service } from "@prisma/client";
import axios, { AxiosResponse } from "axios";
import { prisma } from "../../config/prisma";
import { TTLCache } from "../../config/cache";
import { clientIp } from "../../utils/clientIp";

export type RouteWithService = Route & { service: Service };

const routeCache = new TTLCache<RouteWithService[]>(300_000);
const CACHE_KEY = "active_routes";

// Hop-by-hop headers must not be forwarded (RFC 7230 §6.1).
export const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

/** Active routes (with their service) cached in-process; invalidated on save. */
export async function getActiveRoutes(): Promise<RouteWithService[]> {
  let routes = routeCache.get(CACHE_KEY);
  if (routes === undefined) {
    routes = await prisma.route.findMany({
      where: { isActive: true, service: { isActive: true } },
      include: { service: true },
    });
    routeCache.set(CACHE_KEY, routes);
  }
  return routes;
}

export function invalidateRouteCache(): void {
  routeCache.delete(CACHE_KEY);
}

/** Longest-prefix match. `path` is the request path under /gw/, e.g. `/httpbin/get`. */
export async function matchRoute(path: string): Promise<RouteWithService | null> {
  let best: RouteWithService | null = null;
  for (const route of await getActiveRoutes()) {
    const prefix = route.pathPrefix;
    if (path === prefix || path.startsWith(prefix.replace(/\/+$/, "") + "/")) {
      if (best === null || prefix.length > best.pathPrefix.length) {
        best = route;
      }
    }
  }
  return best;
}

export function allowsMethod(route: Route, method: string): boolean {
  const methods = (route.methods as unknown as string[]) ?? [];
  if (methods.length === 0) return true;
  return methods.map((m) => m.toUpperCase()).includes(method.toUpperCase());
}

export function buildUpstreamUrl(route: RouteWithService, path: string, queryString: string): string {
  let remainder = path;
  if (route.stripPrefix) {
    remainder = path.slice(route.pathPrefix.length) || "/";
    if (!remainder.startsWith("/")) remainder = "/" + remainder;
  }
  let url = route.service.baseUrl.replace(/\/+$/, "") + remainder;
  if (queryString) url = `${url}?${queryString}`;
  return url;
}

export function buildForwardHeaders(req: Request, consumerId: number | null): Record<string, string> {
  const headers: Record<string, string> = {};
  const skip = new Set([
    ...HOP_BY_HOP, "host", "content-length", "authorization", "x-api-key",
    "x-gateway-consumer", "forwarded", "x-real-ip", "cookie",
    ...(req.headers.connection ?? "").toLowerCase().split(",").map(token => token.trim()),
  ]);
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (skip.has(lower) || lower.startsWith("x-forwarded-")) continue;
    headers[name] = Array.isArray(value) ? value.join(", ") : value;
  }

  const ip = clientIp(req);
  headers["X-Forwarded-For"] = ip;
  headers["X-Forwarded-Proto"] = req.secure ? "https" : "http";
  if (consumerId) headers["X-Gateway-Consumer"] = String(consumerId);
  return headers;
}

/** Send the request upstream and return the raw axios response. */
export async function forward(
  route: RouteWithService,
  req: Request,
  path: string
): Promise<AxiosResponse<Buffer>> {
  const consumerId = req.consumer?.id ?? req.authUser?.id ?? null;
  const queryString = req.originalUrl.includes("?") ? req.originalUrl.split("?").slice(1).join("?") : "";
  const url = buildUpstreamUrl(route, path, queryString);
  const headers = buildForwardHeaders(req, consumerId);
  const body = req.rawBody && req.rawBody.length > 0 ? req.rawBody : undefined;

  return axios.request<Buffer>({
    method: req.method as never,
    url,
    headers,
    data: body,
    timeout: route.service.timeoutSeconds * 1000,
    maxRedirects: 0,
    responseType: "arraybuffer",
    validateStatus: () => true, // never throw on 4xx/5xx; we relay them
    decompress: false,
    maxContentLength: 25 * 1024 * 1024,
  });
}
