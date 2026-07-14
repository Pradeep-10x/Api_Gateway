import type { Request, Response, NextFunction } from "express";

/** DRF's IsAuthenticated: 401 unless a consumer was resolved by optionalAuth. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ detail: "Authentication credentials were not provided." });
    return;
  }
  next();
}
