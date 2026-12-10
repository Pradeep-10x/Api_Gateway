import type { Request, Response, NextFunction } from "express";
import { logger } from "../config/logger";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return _next(err);
  const status = (err as { status?: number })?.status;
  if (status && status >= 400 && status < 500) {
    res.status(status).json({ detail: "Invalid request." });
    return;
  }
  logger.error({ err }, "Unhandled request error");
  res.status(500).json({ detail: "Internal server error." });
}
