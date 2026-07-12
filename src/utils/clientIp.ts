import type { Request } from "express";

/** First hop of X-Forwarded-For, else the socket peer. Mirrors the Django helper. */
export function clientIp(req: Request): string {
  const xff = req.header("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.socket.remoteAddress ?? "";
}
