import type { Request } from "express";

/** Express resolves the address using the configured trusted proxies. */
export function clientIp(req: Request): string {
  return req.ip ?? req.socket.remoteAddress ?? "";
}
